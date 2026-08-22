"use client";
import { useFrame, useLoader } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { Aliveness } from "@/lib/aliveness";
import { AVATAR_URL } from "@/lib/config";
import type { TierSettings } from "@/lib/deviceTier";
import { visemesToArkit, visemesToOculus, type LipsyncDriver } from "@/lib/lipsync";
import { metrics } from "@/lib/metrics";
import { accumulateMorphs, applyMorphs, createMorphBinding, type MorphBinding } from "@/lib/morphs";

export type MaterialStyle = "textured" | "stylised";

export type AvatarLoadInfo = {
  morphConvention: MorphBinding["convention"];
  morphTargetCount: number;
  arkitFound: number;
  arkitMissing: string[];
  rawMorphNames: string[];
  triangles: number;
  meshes: string[];
  decodeMs: number | null;
};

/**
 * three's own GLTFLoader + bundled meshopt decoder. drei's useGLTF pulls the loader
 * and decoder from three-stdlib, whose meshopt decoder is older than the codec
 * gltf-transform now emits; it decoded our re-encoded GLB to all-zero positions
 * (silently). Using the decoder that ships with this exact three version avoids that.
 */
const extendLoader = (loader: GLTFLoader) => {
  loader.setMeshoptDecoder(MeshoptDecoder);
};

/** Normalised head height in scene units; the camera and bust are tuned for this. */
const HEAD_HEIGHT = 0.62;
const NECK_BASE_Y = -0.3;

type Rig = {
  head: THREE.Mesh | null;
  binding: MorphBinding;
  eyes: { node: THREE.Object3D; base: THREE.Euler }[];
  teeth: THREE.Object3D | null;
  skinMaterial: THREE.MeshStandardMaterial | null;
  eyeMaterial: THREE.MeshStandardMaterial | null;
  info: AvatarLoadInfo;
};

function buildRig(scene: THREE.Group): Rig {
  let head: THREE.Mesh | null = null;
  let best = 0;
  const meshes: string[] = [];
  let triangles = 0;
  const eyes: Rig["eyes"] = [];
  let teeth: THREE.Object3D | null = null;

  scene.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      meshes.push(mesh.name || mesh.parent?.name || "(unnamed)");
      const index = mesh.geometry.index;
      triangles += index ? index.count / 3 : mesh.geometry.attributes.position.count / 3;
      const count = mesh.morphTargetDictionary ? Object.keys(mesh.morphTargetDictionary).length : 0;
      if (count > best) {
        best = count;
        head = mesh;
      }
      mesh.frustumCulled = false;
    }
    const name = obj.name.toLowerCase();
    if (/^grp_eye(left|right)$/.test(name)) eyes.push({ node: obj, base: obj.rotation.clone() });
    if (name === "teeth") teeth = obj;
  });
  // Models without eye groups: fall back to eye meshes themselves.
  if (eyes.length === 0) {
    scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && /eye/i.test(obj.name) && !/brow|lash/i.test(obj.name)) {
        eyes.push({ node: obj, base: obj.rotation.clone() });
      }
    });
  }

  // Normalise scale/position: height -> HEAD_HEIGHT, neck base -> NECK_BASE_Y, centred on x/z.
  // Reset first so this is idempotent (React StrictMode runs useMemo twice in dev), and
  // measure precisely from vertex positions: geometry bounding boxes include morph-target
  // deltas and would inflate the box several times over.
  scene.scale.setScalar(1);
  scene.position.set(0, 0, 0);
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene, true);
  const size = new THREE.Vector3();
  box.getSize(size);
  const scale = size.y > 0 ? HEAD_HEIGHT / size.y : 1;
  scene.scale.setScalar(scale);
  scene.position.set(-(box.min.x + size.x / 2) * scale, NECK_BASE_Y - box.min.y * scale, -(box.min.z + size.z / 2) * scale);

  // Materials: skin on the head, a separate glossy material on the eyes for catchlights.
  //
  // Always clone from the PRISTINE material stashed on first visit. buildRig runs more
  // than once for the same cached glTF (React StrictMode in dev, and any remount), and
  // cloning "whatever is on the mesh now" would clone an already-modified clone each
  // time: the tint compounds and every pass leaks another GPU material.
  let skinMaterial: THREE.MeshStandardMaterial | null = null;
  let eyeMaterial: THREE.MeshStandardMaterial | null = null;
  const headMesh = head as THREE.Mesh | null;
  if (headMesh) {
    const pristine = (headMesh.userData.pristineMaterial ??= headMesh.material) as THREE.Material;
    const std = pristine as THREE.MeshStandardMaterial;
    skinMaterial = std.isMeshStandardMaterial
      ? (std.clone() as THREE.MeshStandardMaterial)
      : new THREE.MeshStandardMaterial({ color: "#d9b09a" });
    if (headMesh.material !== pristine) (headMesh.material as THREE.Material).dispose();
    headMesh.material = skinMaterial;
    headMesh.castShadow = true;
    headMesh.receiveShadow = true;
  }
  for (const { node } of eyes) {
    node.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const mesh = o as THREE.Mesh;
        const pristine = (mesh.userData.pristineMaterial ??= mesh.material) as THREE.MeshStandardMaterial;
        if (!eyeMaterial) {
          eyeMaterial = pristine.isMeshStandardMaterial
            ? (pristine.clone() as THREE.MeshStandardMaterial)
            : new THREE.MeshStandardMaterial();
          // Low roughness so the environment leaves a visible catchlight. Dead eyes
          // are the single fastest way to make a character read as a corpse.
          eyeMaterial.roughness = 0.12;
          eyeMaterial.metalness = 0;
          eyeMaterial.envMapIntensity = 1.4;
        }
        if (mesh.material !== pristine && mesh.material !== eyeMaterial) (mesh.material as THREE.Material).dispose();
        mesh.material = eyeMaterial;
      }
    });
  }
  if (teeth) {
    (teeth as THREE.Object3D).traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const mesh = o as THREE.Mesh;
        const pristine = (mesh.userData.pristineMaterial ??= mesh.material) as THREE.MeshStandardMaterial;
        if (pristine.isMeshStandardMaterial) {
          const tm = pristine.clone();
          tm.roughness = 0.35;
          tm.metalness = 0;
          if (mesh.material !== pristine) (mesh.material as THREE.Material).dispose();
          mesh.material = tm;
        }
      }
    });
  }

  const binding = createMorphBinding(headMesh?.morphTargetDictionary);
  const glbEntry = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).find((r) => r.name.endsWith(".glb"));
  const sinceDownload = glbEntry ? performance.now() - glbEntry.responseEnd : null;
  // Only meaningful right after the download (HMR re-mounts would otherwise inflate it).
  const decodeMs = sinceDownload !== null && sinceDownload < 30_000 ? Math.max(0, sinceDownload) : null;
  return {
    head: headMesh,
    binding,
    eyes,
    teeth,
    skinMaterial,
    eyeMaterial,
    info: {
      morphConvention: binding.convention,
      morphTargetCount: binding.rawNames.length,
      arkitFound: binding.arkitFound.length,
      arkitMissing: binding.arkitMissing,
      rawMorphNames: binding.rawNames,
      triangles: Math.round(triangles),
      meshes,
      decodeMs,
    },
  };
}

type Props = {
  lipsync: LipsyncDriver;
  aliveness: Aliveness;
  materialStyle: MaterialStyle;
  tierSettings: TierSettings;
  onLoaded?: (info: AvatarLoadInfo) => void;
};

export function Avatar({ lipsync, aliveness, materialStyle, tierSettings, onLoaded }: Props) {
  const gltf = useLoader(GLTFLoader, AVATAR_URL, extendLoader);
  const rig = useMemo(() => buildRig(gltf.scene), [gltf.scene]);
  const pivot = useRef<THREE.Group>(null);
  const bust = useRef<THREE.Group>(null);
  const frameCounter = useRef(0);
  const values = useRef<Record<string, number>>({});

  useEffect(() => {
    metrics.glbDecodeMs = rig.info.decodeMs;
    onLoaded?.(rig.info);
    if (process.env.NODE_ENV !== "production") {
      // Dev-only handle for poking at the rig from the console.
      (window as unknown as { __avatar?: unknown }).__avatar = { rig, scene: gltf.scene };
      console.log("[avatar] loaded", rig.info);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rig]);

  // Material look. "Textured" keeps the scan albedo with a realistic skin response;
  // "stylised" flattens it toward a matte, warmer, clay-like read (less uncanny).
  useEffect(() => {
    // Read the material off the MESH, not off rig.skinMaterial. buildRig runs inside
    // useMemo, and React is free to run it twice and keep only one result (StrictMode
    // does exactly that in dev). The mesh always carries the material that is actually
    // rendered; the rig object we captured may be from the discarded pass, which is why
    // dev rendered an untinted grey head while production rendered the tinted one.
    const skin = (rig.head?.material as THREE.MeshStandardMaterial | undefined) ?? rig.skinMaterial;
    if (!skin || !skin.isMeshStandardMaterial) return;
    skin.metalness = 0;
    if (materialStyle === "textured") {
      // The scan albedo as shipped: a neutral grey "clay" sculpt.
      skin.roughness = 0.58;
      skin.envMapIntensity = 1.0;
      skin.color.setRGB(1, 1, 1);
    } else {
      // Warm it up: the albedo is ~50 % grey, so a >1 multiplier lifts it into a soft,
      // matte skin tone rather than a mannequin. Deliberately not photoreal.
      skin.roughness = 0.86;
      skin.envMapIntensity = 0.6;
      skin.color.setRGB(2.05, 1.5, 1.2);
    }
    if (skin.map) {
      skin.map.anisotropy = tierSettings.anisotropy;
      skin.map.colorSpace = THREE.SRGBColorSpace;
    }
    skin.needsUpdate = true;
  }, [materialStyle, rig, tierSettings.anisotropy]);

  useEffect(() => {
    if (!rig.head) return;
    rig.head.castShadow = tierSettings.shadows;
    rig.head.receiveShadow = tierSettings.shadows;
  }, [rig, tierSettings.shadows]);

  useFrame((_, dt) => {
    const now = performance.now();
    metrics.markFrame(now);
    const d = Math.min(dt, 0.1);

    // --- speech ---
    const lf = lipsync.update(d, now);

    // --- aliveness (optionally every other frame on the low tier) ---
    frameCounter.current++;
    const every = tierSettings.alivenessEveryNFrames;
    if (frameCounter.current % every === 0) aliveness.update(d * every);
    const al = aliveness.out;

    // --- compose morph values ---
    const v = values.current;
    for (const k in v) v[k] = 0;
    if (lipsync.settings.enabled) {
      if (rig.binding.convention === "oculus" || rig.binding.convention === "mixed") visemesToOculus(lf.weights, v);
      if (rig.binding.convention === "arkit" || rig.binding.convention === "mixed") {
        visemesToArkit(lf.weights, lf.energy, lipsync.settings.jawFromEnergy, v);
      }
    }
    accumulateMorphs(v, al.morphs);
    if (rig.head) applyMorphs(rig.head.morphTargetInfluences, rig.binding, v);

    // --- eyes ---
    for (const { node, base } of rig.eyes) {
      node.rotation.set(base.x + al.eyeRotation[0], base.y + al.eyeRotation[1], base.z);
    }

    // --- head sway / posture / breathing ---
    if (pivot.current) {
      pivot.current.rotation.set(al.headRotation[0], al.headRotation[1], al.headRotation[2]);
      pivot.current.position.y = (al.breath - 0.5) * 0.006;
    }
    if (bust.current) {
      const b = (al.breath - 0.5) * 2; // -1..1
      bust.current.scale.set(1 + b * 0.012, 1 + b * 0.02, 1 + b * 0.018);
      bust.current.position.y = b * 0.004;
    }
  });

  return (
    <group>
      {/* shoulders / upper body: procedural stylised bust (the GLB is head-only) */}
      <group ref={bust}>
        <mesh position={[0, NECK_BASE_Y - 0.075, -0.01]} castShadow={tierSettings.shadows} receiveShadow={tierSettings.shadows}>
          <cylinderGeometry args={[0.085, 0.1, 0.17, 24]} />
          <meshStandardMaterial color="#cfa890" roughness={0.85} metalness={0} />
        </mesh>
        <mesh position={[0, NECK_BASE_Y - 0.46, -0.03]} scale={[1, 0.5, 0.62]} castShadow={tierSettings.shadows} receiveShadow={tierSettings.shadows}>
          <sphereGeometry args={[0.46, 48, 24]} />
          <meshStandardMaterial color="#5d6f7c" roughness={0.92} metalness={0} />
        </mesh>
      </group>
      <group ref={pivot}>
        <primitive object={gltf.scene} />
      </group>
    </group>
  );
}

useLoader.preload(GLTFLoader, AVATAR_URL, extendLoader);

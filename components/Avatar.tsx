"use client";
import { useFrame, useLoader } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { Aliveness } from "@/lib/aliveness";
import { getAvatar, type AvatarDef } from "@/lib/config";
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
  /** Oculus visemes present. When 15, viseme weights drive authored shapes directly. */
  oculusVisemes: number;
  rawMorphNames: string[];
  triangles: number;
  meshes: string[];
  /** How many meshes receive morph values (RPM puts visemes on head, teeth AND eyes). */
  morphMeshCount: number;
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

/** Normalised FACE height in scene units; the camera and bust are tuned for this. */
const HEAD_HEIGHT = 0.54;
const NECK_BASE_Y = -0.36;
/** Where the centre of the face should sit, so the camera framing holds for any model. */
// Sits slightly below the camera target so hair, hats and tall hairstyles have headroom:
// framing is measured on the FACE mesh, which by definition excludes whatever is on top.
const FACE_CENTRE = new THREE.Vector3(0, -0.02, 0);

type MorphMesh = { mesh: THREE.Mesh; binding: MorphBinding };

type Rig = {
  head: THREE.Mesh | null;
  binding: MorphBinding;
  /** True when the model provides all 15 Oculus visemes as authored shapes. */
  hasAuthoredVisemes: boolean;
  /** Every mesh carrying morph targets, each with its own index mapping. */
  morphMeshes: MorphMesh[];
  eyes: { node: THREE.Object3D; base: THREE.Euler }[];
  teeth: THREE.Object3D | null;
  skinMaterial: THREE.MeshStandardMaterial | null;
  eyeMaterial: THREE.MeshStandardMaterial | null;
  info: AvatarLoadInfo;
};

/**
 * Precise world-space bounds of a mesh.
 *
 * Two traps, both of which produced a badly framed camera during this spike:
 *  - `geometry.boundingBox` includes morph-target extremes, inflating the box severalfold.
 *  - For a SKINNED mesh the position buffer holds BIND-POSE vertices, and the GPU places
 *    them via bone matrices. Measuring the raw buffer put this avatar's head at y≈0.06
 *    when it actually renders at y≈1.4, so the camera framed its legs. `getVertexPosition`
 *    applies skinning and gives the position that is really drawn.
 */
function preciseBounds(mesh: THREE.Mesh, target: THREE.Box3): THREE.Box3 {
  const pos = mesh.geometry.getAttribute("position");
  const v = new THREE.Vector3();
  const skinned = mesh as THREE.SkinnedMesh;
  const useSkinning = skinned.isSkinnedMesh && typeof skinned.getVertexPosition === "function";
  if (useSkinning) skinned.skeleton?.update();
  target.makeEmpty();
  for (let i = 0; i < pos.count; i++) {
    if (useSkinning) skinned.getVertexPosition(i, v);
    else v.fromBufferAttribute(pos as THREE.BufferAttribute, i);
    target.expandByPoint(v.applyMatrix4(mesh.matrixWorld));
  }
  return target;
}

function buildRig(scene: THREE.Group): Rig {
  let head: THREE.Mesh | null = null;
  let best = 0;
  const meshes: string[] = [];
  let triangles = 0;
  const eyes: Rig["eyes"] = [];
  let teeth: THREE.Object3D | null = null;

  const morphMeshes: MorphMesh[] = [];
  scene.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      meshes.push(mesh.name || mesh.parent?.name || "(unnamed)");
      const index = mesh.geometry.index;
      triangles += index ? index.count / 3 : mesh.geometry.attributes.position.count / 3;
      const count = mesh.morphTargetDictionary ? Object.keys(mesh.morphTargetDictionary).length : 0;
      if (count > 0) {
        // Drive EVERY mesh that has targets. RPM-style avatars split the same viseme
        // across head, teeth and eyes; animating only the head leaves the teeth behind.
        const binding = createMorphBinding(mesh.morphTargetDictionary);
        if (binding.index.size > 0) morphMeshes.push({ mesh, binding });
      }
      // Pick the face by what it can DO, not by size. Two heuristics already failed here:
      // "most morph targets" chose an eyeball (RPM puts the same 72 targets on head,
      // teeth and both eyes), and "most vertices among morph meshes" chose the eyelashes
      // on the MakeHuman model. The face is the mesh that can SPEAK — score by how many
      // mouth shapes it binds, and only use vertex count to break ties.
      if (count > 0) {
        const b = createMorphBinding(mesh.morphTargetDictionary);
        const morphPos = mesh.geometry.morphAttributes?.position;
        let mouthShapes = 0;
        for (const [name, idx] of b.index) {
          if (!name.startsWith("viseme_") && !/^(jaw|mouth)/.test(name)) continue;
          // Count only shapes that actually MOVE this mesh. RocketBox splits a character
          // into body/head/eyes primitives that all carry the identical 175-target list,
          // so counting names alone scores the body as highly as the face — and the body
          // has no facial deltas at all.
          const attr = morphPos?.[idx];
          if (!attr) continue;
          let moves = false;
          for (let v = 0; v < attr.count && !moves; v += 7) {
            if (Math.abs(attr.getX(v)) + Math.abs(attr.getY(v)) + Math.abs(attr.getZ(v)) > 1e-6) moves = true;
          }
          if (moves) mouthShapes++;
        }
        const verts = mesh.geometry.getAttribute("position")?.count ?? 0;
        const score = mouthShapes * 1e6 + verts;
        if (score > best) {
          best = score;
          head = mesh;
        }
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

  // Normalise on the FACE mesh, not the whole model. A head-only scan and a full-body
  // avatar have wildly different overall bounds; framing on the face is the only thing
  // that keeps one camera working for both. Reset first so this is idempotent (React
  // StrictMode runs useMemo twice), and measure precisely from vertex positions, because
  // geometry bounding boxes include morph-target extremes and inflate the box severalfold.
  scene.scale.setScalar(1);
  scene.position.set(0, 0, 0);
  scene.updateMatrixWorld(true);
  const faceMesh = (head as THREE.Mesh | null) ?? null;
  const box = new THREE.Box3();
  if (faceMesh) faceBounds(faceMesh, box);
  else box.setFromObject(scene, true);
  const size = new THREE.Vector3();
  box.getSize(size);
  const centre = new THREE.Vector3();
  box.getCenter(centre);
  const scale = size.y > 0 ? HEAD_HEIGHT / size.y : 1;
  scene.scale.setScalar(scale);
  scene.position.set(
    FACE_CENTRE.x - centre.x * scale,
    FACE_CENTRE.y - centre.y * scale,
    FACE_CENTRE.z - centre.z * scale
  );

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
    // A real viseme set, not necessarily all 15 — MakeHuman ships 14 (no viseme_sil, which
    // is a no-op shape anyway) and VRoid aliases five strong vowels plus a lip-close.
    // Anything at this level is better driven directly than synthesised from ARKit parts.
    hasAuthoredVisemes: binding.oculusFound.length >= 10,
    morphMeshes,
    eyes,
    teeth,
    skinMaterial,
    eyeMaterial,
    info: {
      morphConvention: binding.convention,
      morphTargetCount: binding.rawNames.length,
      arkitFound: binding.arkitFound.length,
      arkitMissing: binding.arkitMissing,
      oculusVisemes: binding.oculusFound.length,
      rawMorphNames: binding.rawNames,
      triangles: Math.round(triangles),
      meshes,
      morphMeshCount: morphMeshes.length,
      decodeMs,
    },
  };
}

/**
 * Bounds of the FACE within a mesh — which is not the same as the bounds of the mesh.
 * MakeHuman-style exports put the facial morph targets on one single whole-body mesh, so
 * measuring the mesh frames the camera on the entire body.
 *
 * The trick: the face is exactly where the facial morph targets move vertices. Take the
 * union of vertices displaced by the mouth and eye shapes and measure only those. This
 * works for a head-only scan, a multi-mesh RPM avatar and a one-mesh MakeHuman body alike,
 * and needs no skeleton.
 */
function faceBounds(mesh: THREE.Mesh, target: THREE.Box3): THREE.Box3 {
  const dict = mesh.morphTargetDictionary;
  const morphAttrs = mesh.geometry.morphAttributes?.position;
  if (!dict || !morphAttrs) return preciseBounds(mesh, target);

  const probes = ["jawOpen", "viseme_aa", "Fcl_MTH_A", "mouthFunnel", "eyeBlinkLeft", "Fcl_EYE_Close_L", "browInnerUp"];
  const attrs = probes.map((n) => (dict[n] !== undefined ? morphAttrs[dict[n]] : null)).filter(Boolean) as THREE.BufferAttribute[];
  if (!attrs.length) return preciseBounds(mesh, target);

  // Largest displacement seen, so the threshold scales with whatever units the model uses.
  let maxLen = 0;
  const lens: number[] = [];
  const count = attrs[0].count;
  for (let i = 0; i < count; i++) {
    let best = 0;
    for (const a of attrs) {
      const l = Math.hypot(a.getX(i), a.getY(i), a.getZ(i));
      if (l > best) best = l;
    }
    lens.push(best);
    if (best > maxLen) maxLen = best;
  }
  if (maxLen <= 0) return preciseBounds(mesh, target);

  const cutoff = maxLen * 0.02;
  const skinned = mesh as THREE.SkinnedMesh;
  const useSkinning = skinned.isSkinnedMesh && typeof skinned.getVertexPosition === "function";
  if (useSkinning) skinned.skeleton?.update();
  const pos = mesh.geometry.getAttribute("position");
  const v = new THREE.Vector3();
  target.makeEmpty();
  let used = 0;
  for (let i = 0; i < count; i++) {
    if (lens[i] < cutoff) continue;
    if (useSkinning) skinned.getVertexPosition(i, v);
    else v.fromBufferAttribute(pos as THREE.BufferAttribute, i);
    target.expandByPoint(v.applyMatrix4(mesh.matrixWorld));
    used++;
  }
  // Too few moving vertices to trust (a model with token morph data) — fall back.
  if (used < 20) return preciseBounds(mesh, target);
  // Facial morphs cover the face but not the skull; add headroom so the crown is not cut.
  const size = new THREE.Vector3();
  target.getSize(size);
  target.max.y += size.y * 0.42;
  target.min.y -= size.y * 0.12;
  return target;
}

type Props = {
  lipsync: LipsyncDriver;
  aliveness: Aliveness;
  materialStyle: MaterialStyle;
  tierSettings: TierSettings;
  avatar: AvatarDef;
  onLoaded?: (info: AvatarLoadInfo) => void;
};

export function Avatar({ lipsync, aliveness, materialStyle, tierSettings, avatar, onLoaded }: Props) {
  const gltf = useLoader(GLTFLoader, avatar.url, extendLoader);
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
      if (rig.hasAuthoredVisemes) {
        // The model ships a shape per viseme, authored by whoever built it. Drive those
        // directly and do NOT also stack the ARKit recipes on top — that double-drives
        // the mouth and over-opens it. Keep only the amplitude-follow on the jaw, which
        // is what actually reads as "in time with the voice".
        visemesToOculus(lf.weights, v);
        if (rig.binding.index.has("jawOpen")) {
          v.jawOpen = (v.jawOpen ?? 0) + lf.energy * lipsync.settings.jawFromEnergy * 0.6;
        }
      } else {
        // No viseme set: synthesise each mouth shape from ARKit components.
        visemesToArkit(lf.weights, lf.energy, lipsync.settings.jawFromEnergy, v);
      }
    }
    accumulateMorphs(v, al.morphs);
    for (const { mesh, binding } of rig.morphMeshes) applyMorphs(mesh.morphTargetInfluences, binding, v);

    // --- eyes ---
    for (const { node, base } of rig.eyes) {
      node.rotation.set(base.x + al.eyeRotation[0], base.y + al.eyeRotation[1], base.z);
    }

    // --- head sway / posture / breathing ---
    if (pivot.current) {
      pivot.current.rotation.set(al.headRotation[0], al.headRotation[1], al.headRotation[2]);
      pivot.current.position.y = (al.breath - 0.5) * 0.006;
    }
    if (bust.current && !avatar.hasBody) {
      const b = (al.breath - 0.5) * 2; // -1..1
      bust.current.scale.set(1 + b * 0.012, 1 + b * 0.02, 1 + b * 0.018);
      bust.current.position.y = b * 0.004;
    }
  });

  return (
    <group>
      {/* Procedural stylised bust — only for head-only models. Avatars that ship their
          own torso (RPM and friends) render it themselves. */}
      <group ref={bust} visible={!avatar.hasBody}>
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

// Preload only the default; the others load on demand when switched in the debug panel.
useLoader.preload(GLTFLoader, getAvatar("").url, extendLoader);

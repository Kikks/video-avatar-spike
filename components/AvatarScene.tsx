"use client";
import { Canvas, useThree } from "@react-three/fiber";
import { Environment, Lightformer } from "@react-three/drei";
import { Suspense, useEffect } from "react";
import * as THREE from "three";
import type { QualityTier, TierSettings } from "@/lib/deviceTier";
import type { AvatarDef } from "@/lib/config";
import type { LipsyncDriver } from "@/lib/lipsync";
import type { Aliveness } from "@/lib/aliveness";
import { Avatar, type MaterialStyle, type AvatarLoadInfo } from "./Avatar";

type Props = {
  lipsync: LipsyncDriver;
  aliveness: Aliveness;
  tier: QualityTier;
  tierSettings: TierSettings;
  materialStyle: MaterialStyle;
  avatar: AvatarDef;
  onAvatarLoaded?: (info: AvatarLoadInfo) => void;
  className?: string;
};

/**
 * Drives the render loop at a fixed rate on the low tier.
 *
 * The Canvas is put into frameloop="never" by its PROP (see below), not by calling
 * setFrameloop() here: <Canvas frameloop> is declarative, so any re-render of the
 * parent re-applies the prop and silently undoes an imperative setFrameloop. This
 * component therefore only pumps advance(); it never changes the mode.
 */
function FrameLimiter({ targetFps }: { targetFps: number }) {
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    if (targetFps <= 0) return;
    const interval = 1000 / targetFps;
    let last = 0;
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last >= interval - 1) {
        last = now;
        advance(now);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [targetFps, advance]);
  return null;
}

/** Procedural soft studio: zero bytes over the network, unlike an HDRI preset. */
function Studio({ resolution, shadows }: { resolution: number; shadows: boolean }) {
  return (
    <>
      <Environment resolution={resolution} frames={1} background={false}>
        {/* big soft key panel, high front-left */}
        <Lightformer form="rect" intensity={2.6} color="#fff4e6" position={[-2.2, 2.4, 3.2]} scale={[4, 3, 1]} target={[0, 0, 0]} />
        {/* fill, front-right, cooler and dimmer */}
        <Lightformer form="rect" intensity={1.1} color="#dfe8f2" position={[3, 0.8, 2.4]} scale={[3, 3, 1]} target={[0, 0, 0]} />
        {/* rim/back light behind right shoulder: separates the head from the backdrop */}
        <Lightformer form="rect" intensity={3.2} color="#ffe9d2" position={[2.4, 1.6, -2.6]} scale={[2.5, 3.5, 1]} target={[0, 0.2, 0]} />
        {/* gentle overhead */}
        <Lightformer form="ring" intensity={0.9} color="#ffffff" position={[0, 4, 0]} scale={3} target={[0, 0, 0]} />
        {/* dark floor so the under-chin does not glow */}
        <Lightformer form="rect" intensity={0.05} color="#1a1714" position={[0, -4, 0]} scale={[8, 8, 1]} rotation-x={Math.PI / 2} />
      </Environment>
      {/* Direct lights on top of the IBL: a soft key slightly off axis and a warm rim. */}
      <directionalLight
        position={[-1.6, 2.0, 2.6]}
        intensity={1.35}
        color="#fff1de"
        castShadow={shadows}
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
        shadow-camera-near={0.5}
        shadow-camera-far={8}
        shadow-camera-left={-1.2}
        shadow-camera-right={1.2}
        shadow-camera-top={1.2}
        shadow-camera-bottom={-1.2}
      />
      <directionalLight position={[2.2, 1.4, -2.4]} intensity={1.8} color="#ffd9b3" />
      <directionalLight position={[2.5, 0.2, 2]} intensity={0.25} color="#d9e4f0" />
    </>
  );
}

export function AvatarScene({ lipsync, aliveness, tier, tierSettings, materialStyle, avatar, onAvatarLoaded, className }: Props) {
  return (
    <div className={`stage-bg ${className ?? "relative h-full w-full"}`}>
      <Canvas
        // Declarative: "never" means we pump frames ourselves at tierSettings.targetFps.
        frameloop={tierSettings.targetFps > 0 ? "never" : "always"}
        dpr={[1, tierSettings.dprCap]}
        shadows={tierSettings.shadows}
        gl={{
          antialias: tier === "high",
          alpha: true,
          powerPreference: "high-performance",
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
        camera={{ fov: 26, near: 0.05, far: 20, position: [0.42, 0.08, 1.75] }}
        onCreated={(state) => {
          state.camera.lookAt(0, 0.02, 0);
          if (process.env.NODE_ENV !== "production") {
            // Dev-only: lets us time a full frame directly (state.advance) instead of
            // relying on requestAnimationFrame, which headless/background tabs throttle.
            (window as unknown as { __r3f?: unknown }).__r3f = state;
          }
        }}
        className="!absolute inset-0"
      >
        <FrameLimiter targetFps={tierSettings.targetFps} />
        <Suspense fallback={null}>
          <Studio resolution={tierSettings.envResolution} shadows={tierSettings.shadows} />
          <Avatar
            key={avatar.id}
            lipsync={lipsync}
            aliveness={aliveness}
            materialStyle={materialStyle}
            tierSettings={tierSettings}
            avatar={avatar}
            onLoaded={onAvatarLoaded}
          />
        </Suspense>
      </Canvas>
    </div>
  );
}

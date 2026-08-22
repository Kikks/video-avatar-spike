/**
 * Rough device-tier detection. Deliberately crude: the point is to pick a sane
 * default on a budget Android phone and let the debug panel override it.
 */

export type QualityTier = "high" | "low";

export type DeviceProfile = {
  tier: QualityTier;
  reasons: string[];
  hardwareConcurrency: number | null;
  deviceMemoryGb: number | null;
  screen: { width: number; height: number; dpr: number };
  renderer: string | null;
  vendor: string | null;
  webgl2: boolean;
  webgpu: boolean;
  isMobileUA: boolean;
  reducedMotion: boolean;
  userAgent: string;
};

export type TierSettings = {
  dprCap: number;
  shadows: boolean;
  /** Resolution of the procedural studio environment map. */
  envResolution: number;
  /** Aliveness update divider: 1 = every frame, 2 = every other frame. */
  alivenessEveryNFrames: number;
  /** Frame-rate cap applied by the render loop (0 = uncapped / vsync). */
  targetFps: number;
  /** Anisotropic filtering for the face texture. */
  anisotropy: number;
};

export const TIER_SETTINGS: Record<QualityTier, TierSettings> = {
  high: { dprCap: 2, shadows: true, envResolution: 256, alivenessEveryNFrames: 1, targetFps: 0, anisotropy: 4 },
  low: { dprCap: 1, shadows: false, envResolution: 64, alivenessEveryNFrames: 2, targetFps: 30, anisotropy: 1 },
};

// GPUs that are known to struggle with a lit, morph-target-heavy scene at DPR 2.
const WEAK_GPU = /Mali-4\d\d|Mali-T\d{3}|Mali-G3\d|Mali-G5[0-2]|Mali-G7[12]\b|Adreno \(TM\) [1-5]\d\d\b|Adreno \(TM\) 6[01]\d\b|PowerVR|SwiftShader|llvmpipe|Intel\(R\) HD Graphics [2-4]\d{3}|Apple A[789]\b/i;

export function detectDeviceProfile(): DeviceProfile {
  const nav = typeof navigator !== "undefined" ? navigator : null;
  const win = typeof window !== "undefined" ? window : null;
  const reasons: string[] = [];

  const hardwareConcurrency = nav?.hardwareConcurrency ?? null;
  const deviceMemoryGb = (nav as (Navigator & { deviceMemory?: number }) | null)?.deviceMemory ?? null;
  const dpr = win?.devicePixelRatio ?? 1;
  const width = win?.screen?.width ?? 0;
  const height = win?.screen?.height ?? 0;
  const userAgent = nav?.userAgent ?? "";
  const isMobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
  const reducedMotion = !!win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  let renderer: string | null = null;
  let vendor: string | null = null;
  let webgl2 = false;
  if (typeof document !== "undefined") {
    try {
      const canvas = document.createElement("canvas");
      const gl = (canvas.getContext("webgl2") as WebGL2RenderingContext | null) ?? canvas.getContext("webgl");
      if (gl) {
        webgl2 = gl instanceof WebGL2RenderingContext;
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        if (ext) {
          renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
          vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL));
        } else {
          renderer = String(gl.getParameter(gl.RENDERER));
          vendor = String(gl.getParameter(gl.VENDOR));
        }
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch {
      /* ignore */
    }
  }
  const webgpu = !!(nav && "gpu" in nav);

  let tier: QualityTier = "high";
  if (!webgl2) {
    tier = "low";
    reasons.push("no WebGL2");
  }
  if (deviceMemoryGb !== null && deviceMemoryGb <= 4) {
    tier = "low";
    reasons.push(`deviceMemory ${deviceMemoryGb} GB`);
  }
  if (hardwareConcurrency !== null && hardwareConcurrency <= 4 && isMobileUA) {
    tier = "low";
    reasons.push(`${hardwareConcurrency} cores on mobile`);
  }
  if (renderer && WEAK_GPU.test(renderer)) {
    tier = "low";
    reasons.push(`GPU: ${renderer}`);
  }
  if (isMobileUA && Math.min(width, height) > 0 && Math.min(width, height) <= 400) {
    tier = "low";
    reasons.push(`small screen ${width}x${height}`);
  }
  if (tier === "high") reasons.push("no low-tier signals");

  return {
    tier,
    reasons,
    hardwareConcurrency,
    deviceMemoryGb,
    screen: { width, height, dpr },
    renderer,
    vendor,
    webgl2,
    webgpu,
    isMobileUA,
    reducedMotion,
    userAgent,
  };
}

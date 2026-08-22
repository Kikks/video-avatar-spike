/**
 * Morph-target mapping layer. The avatar driver speaks in canonical ARKit names
 * (e.g. "jawOpen", "eyeBlinkLeft"); this module resolves those onto whatever the
 * GLB actually exposes, so the same code works with:
 *   - ARKit models using "Left/Right" suffixes   (jawOpen, eyeBlinkLeft, ...)
 *   - ARKit models using "_L/_R" suffixes        (eyeBlink_L, ...)  <- facecap.glb
 *   - ARKit names with a namespace prefix        (blendShape1.jawOpen)
 *   - Oculus/RPM viseme targets                  (viseme_aa, viseme_PP, ...)
 */

export const ARKIT_SHAPES = [
  "eyeBlinkLeft", "eyeLookDownLeft", "eyeLookInLeft", "eyeLookOutLeft", "eyeLookUpLeft", "eyeSquintLeft", "eyeWideLeft",
  "eyeBlinkRight", "eyeLookDownRight", "eyeLookInRight", "eyeLookOutRight", "eyeLookUpRight", "eyeSquintRight", "eyeWideRight",
  "jawForward", "jawLeft", "jawRight", "jawOpen",
  "mouthClose", "mouthFunnel", "mouthPucker", "mouthLeft", "mouthRight",
  "mouthSmileLeft", "mouthSmileRight", "mouthFrownLeft", "mouthFrownRight", "mouthDimpleLeft", "mouthDimpleRight",
  "mouthStretchLeft", "mouthStretchRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
  "mouthPressLeft", "mouthPressRight", "mouthLowerDownLeft", "mouthLowerDownRight", "mouthUpperUpLeft", "mouthUpperUpRight",
  "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
  "cheekPuff", "cheekSquintLeft", "cheekSquintRight", "noseSneerLeft", "noseSneerRight", "tongueOut",
] as const;
export type ArkitShape = (typeof ARKIT_SHAPES)[number];

export const OCULUS_VISEMES = [
  "viseme_sil", "viseme_PP", "viseme_FF", "viseme_TH", "viseme_DD", "viseme_kk", "viseme_CH", "viseme_SS",
  "viseme_nn", "viseme_RR", "viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U",
] as const;
export type OculusViseme = (typeof OCULUS_VISEMES)[number];

export type MorphConvention = "arkit" | "oculus" | "mixed" | "none";

export type MorphBinding = {
  convention: MorphConvention;
  /** canonical name -> morphTargetInfluences index */
  index: Map<string, number>;
  rawNames: string[];
  arkitFound: ArkitShape[];
  arkitMissing: ArkitShape[];
  oculusFound: OculusViseme[];
};

const ARKIT_LOOKUP = new Map(ARKIT_SHAPES.map((n) => [n.toLowerCase(), n]));
const OCULUS_LOOKUP = new Map(OCULUS_VISEMES.map((n) => [n.toLowerCase(), n]));

/** Normalise a raw morph-target name into something we can match on. */
export function canonicaliseMorphName(raw: string): string {
  let n = raw.trim();
  const dot = n.lastIndexOf(".");
  if (dot >= 0) n = n.slice(dot + 1);
  n = n.replace(/_L$/i, "Left").replace(/_R$/i, "Right");
  n = n.replace(/^blendshape\d*[._-]?/i, "");
  return n;
}

export function createMorphBinding(dictionary: Record<string, number> | undefined): MorphBinding {
  const index = new Map<string, number>();
  const rawNames = dictionary ? Object.keys(dictionary) : [];
  const arkitFound = new Set<ArkitShape>();
  const oculusFound = new Set<OculusViseme>();
  for (const raw of rawNames) {
    const idx = dictionary![raw];
    const canon = canonicaliseMorphName(raw);
    const arkit = ARKIT_LOOKUP.get(canon.toLowerCase());
    if (arkit && !index.has(arkit)) {
      index.set(arkit, idx);
      arkitFound.add(arkit);
      continue;
    }
    const oculus = OCULUS_LOOKUP.get(canon.toLowerCase()) ?? OCULUS_LOOKUP.get(raw.toLowerCase());
    if (oculus && !index.has(oculus)) {
      index.set(oculus, idx);
      oculusFound.add(oculus);
    }
  }
  const convention: MorphConvention =
    arkitFound.size && oculusFound.size ? "mixed" : arkitFound.size ? "arkit" : oculusFound.size ? "oculus" : "none";
  return {
    convention,
    index,
    rawNames,
    arkitFound: [...arkitFound],
    arkitMissing: ARKIT_SHAPES.filter((s) => !arkitFound.has(s)),
    oculusFound: [...oculusFound],
  };
}

/**
 * Write a full set of influences. Every bound target is written every frame
 * (absent keys become 0) so that toggling a layer off never leaves stale values.
 */
export function applyMorphs(
  influences: number[] | undefined,
  binding: MorphBinding,
  values: Record<string, number>
): void {
  if (!influences) return;
  for (const [name, idx] of binding.index) {
    const v = values[name];
    influences[idx] = v === undefined ? 0 : v < 0 ? 0 : v > 1 ? 1 : v;
  }
}

/** Add b into a (in place), summing overlapping keys. */
export function accumulateMorphs(a: Record<string, number>, b: Record<string, number | undefined>): void {
  for (const k in b) {
    const v = b[k];
    if (v === undefined) continue;
    a[k] = (a[k] ?? 0) + v;
  }
}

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

export type MorphConvention = "arkit" | "oculus" | "mixed" | "vroid" | "none";

/**
 * VRoid / VRM models name their shapes Fcl_MTH_A, Fcl_EYE_Close_L and so on, and ship
 * only the five Japanese vowel mouths rather than 15 visemes. Rather than teach every
 * caller a third vocabulary, we ALIAS those targets onto the canonical names the rest of
 * the app already speaks — so the aliveness layer and the viseme driver work untouched.
 *
 * The vowels are the ones that carry the read anyway, and Fcl_MTH_Close gives VRoid
 * something the ARKit scan could not do convincingly: actually shut the lips on a P/B/M.
 */
const VROID_ALIASES: Record<string, string[]> = {
  viseme_aa: ["Fcl_MTH_A"],
  viseme_E: ["Fcl_MTH_E"],
  viseme_I: ["Fcl_MTH_I"],
  viseme_O: ["Fcl_MTH_O"],
  viseme_U: ["Fcl_MTH_U"],
  viseme_PP: ["Fcl_MTH_Close"],
  // consonants without a VRoid equivalent borrow the nearest vowel shape
  viseme_SS: ["Fcl_MTH_I"],
  viseme_CH: ["Fcl_MTH_U"],
  viseme_nn: ["Fcl_MTH_Small"],
  viseme_kk: ["Fcl_MTH_Small"],
  jawOpen: ["Fcl_MTH_A"],
  eyeBlinkLeft: ["Fcl_EYE_Close_L", "Fcl_EYE_Close"],
  eyeBlinkRight: ["Fcl_EYE_Close_R", "Fcl_EYE_Close"],
  browInnerUp: ["Fcl_BRW_Surprised"],
  browOuterUpLeft: ["Fcl_BRW_Surprised"],
  browOuterUpRight: ["Fcl_BRW_Surprised"],
  mouthSmileLeft: ["Fcl_MTH_Joy"],
  mouthSmileRight: ["Fcl_MTH_Joy"],
  eyeWideLeft: ["Fcl_EYE_Surprised"],
  eyeWideRight: ["Fcl_EYE_Surprised"],
};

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
  // Microsoft RocketBox indexes its shapes: AK_25_JawOpen, AA_VI_10_aa, AU_12_... .
  // Strip the index so ARKit names match, and turn the viseme block into viseme_*.
  const viseme = /^AA_VI_\d{2}_(.+)$/.exec(n);
  if (viseme) {
    const v = viseme[1];
    // RocketBox spells them Sil/KK; the Oculus set is sil/kk.
    const fixed = v === "Sil" ? "sil" : v === "KK" ? "kk" : v;
    return `viseme_${fixed}`;
  }
  n = n.replace(/^AK_\d{2}_/, "");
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
  // VRoid/VRM: alias its Fcl_* targets onto canonical names, without overwriting anything
  // the model already provides under a name we recognise.
  const byRawName = new Map(rawNames.map((n) => [n, dictionary![n]]));
  let vroidAliased = 0;
  for (const [canonical, candidates] of Object.entries(VROID_ALIASES)) {
    if (index.has(canonical)) continue;
    for (const raw of candidates) {
      const idx = byRawName.get(raw);
      if (idx !== undefined) {
        index.set(canonical, idx);
        if (canonical.startsWith("viseme_")) oculusFound.add(canonical as OculusViseme);
        vroidAliased++;
        break;
      }
    }
  }

  const convention: MorphConvention = vroidAliased
    ? "vroid"
    : arkitFound.size && oculusFound.size
      ? "mixed"
      : arkitFound.size
        ? "arkit"
        : oculusFound.size
          ? "oculus"
          : "none";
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

/**
 * Energy-based lip sync.
 *
 * Pipeline: remote MediaStream -> AudioContext.createMediaStreamSource
 *           -> wawa-lipsync's AnalyserNode (frequency-band features + a discrete viseme)
 *           -> our smoothing / gain / rest-pose logic
 *           -> canonical ARKit (or Oculus) morph values.
 *
 * Note on wawa-lipsync: its `connectAudio()` only accepts an HTMLMediaElement that
 * has a `src` (it calls createMediaElementSource and also wires the analyser to the
 * speakers). A WebRTC remote stream lives in `srcObject`, so we bypass connectAudio
 * and connect our own MediaStreamAudioSourceNode into the library's analyser. The
 * analyser is routed to the destination through a zero-gain node purely so the
 * graph keeps pulling samples; it is inaudible. Playback stays on the <audio> element.
 */
import { Lipsync } from "wawa-lipsync";
import type { ArkitShape } from "./morphs";
import { TextVisemeCursor } from "./textVisemes";

/**
 * Module scope on purpose: the browser allows exactly one MediaElementAudioSourceNode
 * per element per document, regardless of how many drivers we create.
 */
const elementSources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

export const VISEME_NAMES = ["sil", "PP", "FF", "TH", "DD", "kk", "CH", "SS", "nn", "RR", "aa", "E", "I", "O", "U"] as const;
export type VisemeName = (typeof VISEME_NAMES)[number];

/**
 * How mouth shapes are chosen.
 *  - "classifier": wawa-lipsync's own 15-way decision, one winner per frame.
 *  - "blend": our vowel-space blend (default). See computeVowelSpace below for why.
 */
export type LipsyncMode = "classifier" | "blend" | "text";

export type LipsyncSettings = {
  enabled: boolean;
  mode: LipsyncMode;
  /** In "text" mode, how much the transcript overrides the acoustic estimate (0..1). */
  textWeight: number;
  /** Per-frame lerp factor at 60 fps while a shape is opening (attack). Brief: 0.3-0.5. */
  smoothing: number;
  /** Per-frame lerp factor at 60 fps while a shape is closing (release / decay to rest). */
  release: number;
  /** Overall mouth gain. */
  gain: number;
  /** wawa "volume" below this counts as silence (0..1 scale). */
  threshold: number;
  /** How much the jaw follows the raw amplitude envelope on top of the viseme recipe. */
  jawFromEnergy: number;
};

export const DEFAULT_LIPSYNC_SETTINGS: LipsyncSettings = {
  enabled: true,
  // "text" degrades to the acoustic blend whenever the transcript is unavailable or has
  // run dry, so it is safe as the default: a live session always has one.
  mode: "text",
  // Swept against bilabial placement on the calibration clip: 0.40 -> ratio 1.8,
  // 0.65 -> 7.1, 0.85 -> 8.9, 1.00 -> 9.2. It plateaus past 0.85, and going all the way to
  // 1.0 throws away the acoustic anchor that catches a missed onset or a mispronounced
  // word, for a 3% gain. 0.85 keeps the safety net.
  textWeight: 0.85,
  smoothing: 0.4,
  release: 0.22,
  gain: 1.0,
  threshold: 0.035,
  jawFromEnergy: 0.18,
};

export type LipsyncFrame = {
  viseme: VisemeName;
  /** 0..1 normalised speech energy after gating and gain. */
  energy: number;
  volume: number;
  centroid: number;
  bands: number[];
  /** Smoothed per-viseme weights, 0..1. */
  weights: Record<VisemeName, number>;
  speaking: boolean;
  lastAudioAt: number;
  peak: number;
  source: "none" | "stream" | "element";
};

/**
 * Blend mouth shapes from the spectrum instead of picking one winner.
 *
 * Measured on a 12-second clip, wawa-lipsync's own classifier returns `viseme_E` for
 * **62% of all speaking frames** (413 of 663). That is not a property of the speech — it
 * is structural: reading its scoring function, E is hard-coded to score 1.0, the largest
 * constant in it, and a 1.3x "consistency" bonus then keeps whatever won last frame. The
 * raw score vector confirms it, sitting at a near-constant E:1.00 O:0.70 U:0.70 frame
 * after frame. Blending those scores would only average constants together.
 *
 * So this ignores the classifier and uses the two features that genuinely track vowel
 * identity — the first two formant regions — as a 2D coordinate:
 *
 *   openness  (F1, 200-800 Hz)   jaw open  <-> jaw closed
 *   frontness (F2, 800-2500 Hz)  lips spread <-> lips rounded
 *
 * The five vowels sit at known places in that space; weighting by distance gives a
 * continuous, co-articulated blend rather than a sequence of discrete poses. Fricatives
 * come from the 2.5-8 kHz bands, which is where they actually live, and a sharp drop in
 * energy while still mid-utterance is treated as a stop closure and closes the lips.
 */
const VOWEL_ANCHORS: Array<{ v: VisemeName; open: number; front: number }> = [
  { v: "aa", open: 1.0, front: 0.35 },
  { v: "E", open: 0.5, front: 0.8 },
  { v: "I", open: 0.2, front: 1.0 },
  { v: "O", open: 0.55, front: 0.15 },
  { v: "U", open: 0.15, front: 0.05 },
];

function emptyWeights(): Record<VisemeName, number> {
  return Object.fromEntries(VISEME_NAMES.map((n) => [n, 0])) as Record<VisemeName, number>;
}

/** Frame-rate independent lerp: k is the per-frame factor at 60 fps. */
export function lerpFrameRate(current: number, target: number, k60: number, dt: number): number {
  const alpha = 1 - Math.pow(1 - Math.min(0.999, Math.max(0, k60)), dt * 60);
  return current + (target - current) * alpha;
}

/** English runs about 4 syllables per second in conversational speech. */
const NOMINAL_SYLLABLES_PER_SEC = 4;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class LipsyncDriver {
  readonly frame: LipsyncFrame = {
    viseme: "sil",
    energy: 0,
    volume: 0,
    centroid: 0,
    bands: [],
    weights: emptyWeights(),
    speaking: false,
    lastAudioAt: 0,
    peak: 0.15,
    source: "none",
  };
  settings: LipsyncSettings = { ...DEFAULT_LIPSYNC_SETTINGS };
  /** Fires when energy crosses the speaking threshold after silence. Used for latency metrics. */
  onAudible: ((at: number) => void) | null = null;

  private lip: Lipsync | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: AudioNode | null = null;
  private sink: GainNode | null = null;
  private routedToDestination = false;
  private wasSpeaking = false;
  /** Adaptive ranges for the vowel-space mapping (voice- and codec-dependent). */
  private f1Range = { lo: 0.02, hi: 0.2 };
  private f2Range = { lo: 0.02, hi: 0.2 };
  private hfRange = { lo: 0.01, hi: 0.15 };
  private prevEnergy = 0;
  private closureUntil = 0;
  /** Expected shapes from the streamed transcript; timing comes from the audio. */
  readonly textCursor = new TextVisemeCursor();
  private envSlow = 0;
  private envFast = 0;
  private lastSyllableAt = 0;
  private speakingMs = 0;
  syllableCount = 0;

  get audioContext() {
    return this.ctx;
  }

  /** Create the AudioContext. Call from a user gesture (Start click). */
  ensure(): boolean {
    if (this.lip) {
      void this.ctx?.resume();
      return true;
    }
    if (typeof window === "undefined") return false;
    const lip = new Lipsync({ fftSize: 2048, historySize: 8 });
    // `audioContext` / `analyser` are TypeScript-private but plain JS properties.
    const inner = lip as unknown as { audioContext: AudioContext; analyser: AnalyserNode };
    this.ctx = inner.audioContext;
    this.analyser = inner.analyser;
    // The analyser's own temporal smoothing; lower = snappier, more jitter.
    this.analyser.smoothingTimeConstant = 0.55;
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.analyser.connect(this.sink);
    this.sink.connect(this.ctx.destination);
    this.lip = lip;
    void this.ctx.resume();
    return true;
  }

  /** Tap a MediaStream (the WebRTC remote track). Playback is NOT routed through here. */
  attachStream(stream: MediaStream) {
    if (!this.ensure()) return;
    this.detachSource();
    const src = this.ctx!.createMediaStreamSource(stream);
    src.connect(this.analyser!);
    this.sourceNode = src;
    this.frame.source = "stream";
    this.resetState();
  }

  /**
   * Tap an <audio>/<video> element (local test clips).
   *
   * `createMediaElementSource` may only be called ONCE per element for the lifetime of
   * the document, and it permanently reroutes that element's audio into the graph that
   * captured it. So: cache the node per element at module scope, and if the element is
   * already bound to a different AudioContext (driver rebuilt, e.g. hot reload), fall
   * back to `captureStream()`, which taps without taking ownership of playback.
   */
  attachElement(el: HTMLMediaElement) {
    if (!this.ensure()) return;
    this.detachSource();
    const ctx = this.ctx!;
    const cached = elementSources.get(el);
    if (cached && cached.context === ctx) {
      cached.connect(this.analyser!);
      cached.connect(ctx.destination); // captured elements are only audible via the graph
      this.sourceNode = cached;
      this.routedToDestination = true;
    } else if (!cached) {
      const node = ctx.createMediaElementSource(el);
      elementSources.set(el, node);
      node.connect(this.analyser!);
      node.connect(ctx.destination);
      this.sourceNode = node;
      this.routedToDestination = true;
    } else {
      const capturable = el as HTMLMediaElement & { captureStream?: () => MediaStream };
      if (typeof capturable.captureStream !== "function") {
        console.warn("[lipsync] element already bound to another AudioContext and captureStream is unavailable");
        return;
      }
      const node = ctx.createMediaStreamSource(capturable.captureStream());
      node.connect(this.analyser!);
      this.sourceNode = node; // playback stays on the element itself
      this.routedToDestination = false;
    }
    this.frame.source = "element";
    this.resetState();
  }

  detachSource() {
    try {
      this.sourceNode?.disconnect();
    } catch {
      /* already disconnected */
    }
    this.sourceNode = null;
    this.routedToDestination = false;
    this.frame.source = "none";
  }

  /** Call once per rendered frame. */
  update(dt: number, now: number = performance.now()): LipsyncFrame {
    const f = this.frame;
    const s = this.settings;
    if (!this.lip || !s.enabled || f.source === "none") {
      this.decayAll(dt);
      return f;
    }
    this.lip.processAudio();
    const feat = this.lip.features;
    const volume = feat?.volume ?? 0;
    f.volume = volume;
    f.centroid = feat?.centroid ?? 0;
    f.bands = feat?.bands ?? [];

    // Adaptive gain: track the recent peak (half-life ~4 s) so a quiet voice still
    // opens the mouth and a loud one does not pin it open.
    f.peak = Math.max(0.12, f.peak * Math.pow(0.5, dt / 4), volume);
    const normalised = clamp01((volume - s.threshold) / Math.max(0.02, f.peak - s.threshold));
    f.energy = clamp01(normalised * s.gain);

    const speaking = f.energy > 0.03;
    if (speaking) {
      f.lastAudioAt = now;
      if (!this.wasSpeaking) this.onAudible?.(now);
    }
    this.wasSpeaking = speaking;
    f.speaking = speaking;

    const raw = String(this.lip.viseme).replace("viseme_", "") as VisemeName;
    f.viseme = (VISEME_NAMES as readonly string[]).includes(raw) ? raw : "sil";

    // Syllable clock: a fast envelope crossing above a slower one is an onset. This is
    // what advances the transcript cursor, so timing stays with the audio.
    this.envFast += (f.energy - this.envFast) * (1 - Math.exp(-dt * 30));
    this.envSlow += (f.energy - this.envSlow) * (1 - Math.exp(-dt * 4));
    // Tuned against a 40s reference clip: the first threshold found ~1.1 onsets/sec where
    // English runs at 3-5, so the transcript cursor consumed the script at a third of
    // speaking rate and drifted further behind with every sentence.
    const onset =
      speaking &&
      this.envFast > this.envSlow * 1.1 + 0.02 &&
      now - this.lastSyllableAt > 95;
    if (speaking) this.speakingMs += dt * 1000;
    if (onset) {
      this.lastSyllableAt = now;
      this.syllableCount++;
      if (s.mode === "text") {
        // Drift correction. Onset detection is never exactly right, and an error that
        // accumulates means showing the mouth shape for the wrong syllable — an identity
        // error, which is the very thing the transcript is here to fix. Elapsed speaking
        // time gives a second, independent estimate of how far in we should be; if the two
        // disagree by more than a couple of syllables, believe the clock.
        const expected = (this.speakingMs / 1000) * NOMINAL_SYLLABLES_PER_SEC;
        const ahead = this.textCursor.nucleiConsumed - expected;
        if (ahead < 2.5) this.textCursor.advanceSyllable(now);
        if (ahead < -2.5) this.textCursor.advanceSyllable(now);   // catch up
      }
    }

    let targets: Partial<Record<VisemeName, number>>;
    if (s.mode === "classifier") targets = this.classifierTargets(f, speaking);
    else if (s.mode === "text") targets = this.textTargets(f, speaking, now, dt);
    else targets = this.blendTargets(f, speaking, now, dt);
    for (const name of VISEME_NAMES) {
      const target = targets[name] ?? 0;
      const cur = f.weights[name];
      const k = target > cur ? s.smoothing : s.release;
      f.weights[name] = lerpFrameRate(cur, target, k, dt);
    }
    this.prevEnergy = f.energy;
    return f;
  }

  /** One winner per frame — wawa-lipsync's own behaviour, kept for A/B comparison. */
  private classifierTargets(f: LipsyncFrame, speaking: boolean): Partial<Record<VisemeName, number>> {
    const out: Partial<Record<VisemeName, number>> = {};
    if (speaking && f.viseme !== "sil") out[f.viseme] = f.energy;
    return out;
  }

  /**
   * Transcript-driven shapes, timed by the audio.
   *
   * The acoustic blend supplies a base (and the whole answer when the transcript has run
   * out or drifted), and the shape the text says we should be making is mixed on top at
   * `textWeight`. Errors therefore degrade to "the acoustic guess" rather than to a stall,
   * and the two cues text is uniquely good at — lips meeting on p/b/m, rounding on oo/oh —
   * arrive from the text instead of being guessed from a spectrum that cannot see them.
   */
  private textTargets(
    f: LipsyncFrame,
    speaking: boolean,
    now: number,
    dt: number
  ): Partial<Record<VisemeName, number>> {
    const acoustic = this.blendTargets(f, speaking, now, dt);
    if (!speaking) return acoustic;
    const expected = this.textCursor.current(now);
    if (!expected) return acoustic;

    const w = Math.min(1, Math.max(0, this.settings.textWeight));
    const out: Partial<Record<VisemeName, number>> = {};
    for (const name of VISEME_NAMES) out[name] = (acoustic[name] ?? 0) * (1 - w);
    // A closure is a closure: do not let the acoustic estimate hold the mouth open
    // underneath a p/b/m the text told us about.
    if (expected.viseme === "PP" || expected.viseme === "sil") {
      for (const name of VISEME_NAMES) out[name] = (out[name] ?? 0) * 0.25;
    }
    if (expected.viseme !== "sil") {
      out[expected.viseme] = (out[expected.viseme] ?? 0) + Math.max(f.energy, 0.35) * w;
    }
    return out;
  }

  /** Continuous blend from the spectrum. See the note on VOWEL_ANCHORS. */
  private blendTargets(
    f: LipsyncFrame,
    speaking: boolean,
    now: number,
    dt: number
  ): Partial<Record<VisemeName, number>> {
    const out: Partial<Record<VisemeName, number>> = {};
    const b = f.bands;
    if (!speaking || b.length < 7) return out;

    // Formant-region energies. Bands are 50-200, 200-400, 400-800, 800-1500,
    // 1500-2500, 2500-4000, 4000-8000 Hz.
    const f1 = b[1] + b[2];            // 200-800   : jaw openness
    const f2 = b[3] + b[4];            // 800-2500  : lip spread vs round
    const hf = b[5] + b[6];            // 2.5-8k    : fricative energy

    const track = (r: { lo: number; hi: number }, v: number) => {
      // Slow-adapting range so the mapping follows the voice rather than fixed thresholds.
      const decay = Math.pow(0.5, dt / 3);
      r.hi = Math.max(v, r.hi * decay + v * (1 - decay) * 0.2, 0.05);
      r.lo = Math.min(v, r.lo * decay + v * (1 - decay) * 0.2);
      const span = Math.max(0.02, r.hi - r.lo);
      return Math.min(1, Math.max(0, (v - r.lo) / span));
    };
    const openness = track(this.f1Range, f1);
    const frontness = track(this.f2Range, f2);
    const fric = track(this.hfRange, hf);

    // Stop closure: a sharp energy drop mid-utterance is a p/b/t/k closure, not the end
    // of a phrase. Briefly shut the lips — the single most missed cue in energy lipsync.
    if (this.prevEnergy - f.energy > 0.35) this.closureUntil = now + 90;
    const closing = now < this.closureUntil;

    // Inverse-distance weights over the vowel anchors.
    let total = 0;
    const w: Array<[VisemeName, number]> = [];
    for (const a of VOWEL_ANCHORS) {
      const d = Math.hypot(a.open - openness, a.front - frontness);
      // Sharper falloff than inverse-square: with a soft kernel all five vowels sit
      // part-open at once and the mouth reads as mush rather than as speech.
      const weight = 1 / (d * d * d + 0.02);
      w.push([a.v, weight]);
      total += weight;
    }
    const fricative = Math.min(1, Math.max(0, (fric - 0.68) * 2.4));
    const vowelShare = (1 - fricative * 0.6) * (closing ? 0.25 : 1);
    for (const [v, weight] of w) out[v] = (weight / total) * f.energy * vowelShare;

    if (fricative > 0.01) {
      // Higher centroid reads as s/z, lower as f/v or sh.
      const sibilance = Math.min(1, Math.max(0, (f.centroid - 3000) / 3000));
      out.SS = (out.SS ?? 0) + f.energy * fricative * sibilance;
      out.FF = (out.FF ?? 0) + f.energy * fricative * (1 - sibilance) * 0.7;
      out.CH = (out.CH ?? 0) + f.energy * fricative * (1 - sibilance) * 0.3;
    }
    if (closing) out.PP = (out.PP ?? 0) + Math.max(0.35, f.energy) * 0.9;
    return out;
  }

  private decayAll(dt: number) {
    const f = this.frame;
    for (const name of VISEME_NAMES) f.weights[name] = lerpFrameRate(f.weights[name], 0, this.settings.release, dt);
    f.energy = lerpFrameRate(f.energy, 0, this.settings.release, dt);
    f.speaking = false;
    f.viseme = "sil";
    this.wasSpeaking = false;
  }

  private resetState() {
    this.speakingMs = 0;
    this.textCursor.reset();
    const f = this.frame;
    for (const name of VISEME_NAMES) f.weights[name] = 0;
    f.energy = 0;
    f.speaking = false;
    f.peak = 0.15;
    this.wasSpeaking = false;
  }

  dispose() {
    this.detachSource();
    try {
      this.sink?.disconnect();
    } catch {}
    void this.ctx?.close().catch(() => {});
    this.lip = null;
    this.ctx = null;
    this.analyser = null;
  }
}

// ---------------------------------------------------------------------------
// Viseme -> ARKit recipes. Each recipe is the mouth shape at full intensity.
// Scaled by the smoothed weight, then summed. Tuned by eye on facecap.glb.
// ---------------------------------------------------------------------------
export const ARKIT_VISEME_RECIPES: Record<VisemeName, Partial<Record<ArkitShape, number>>> = {
  sil: {},
  PP: { mouthPressLeft: 0.55, mouthPressRight: 0.55, mouthClose: 0.35, jawOpen: 0.05 },
  FF: { mouthRollLower: 0.5, mouthPressLeft: 0.2, mouthPressRight: 0.2, jawOpen: 0.1, mouthLowerDownLeft: 0.1, mouthLowerDownRight: 0.1 },
  TH: { tongueOut: 0.35, jawOpen: 0.2, mouthStretchLeft: 0.1, mouthStretchRight: 0.1 },
  DD: { jawOpen: 0.18, mouthShrugUpper: 0.15, mouthStretchLeft: 0.1, mouthStretchRight: 0.1 },
  kk: { jawOpen: 0.22, mouthStretchLeft: 0.12, mouthStretchRight: 0.12 },
  CH: { mouthFunnel: 0.45, mouthPucker: 0.2, jawOpen: 0.12, mouthShrugUpper: 0.1 },
  SS: { mouthStretchLeft: 0.3, mouthStretchRight: 0.3, mouthSmileLeft: 0.12, mouthSmileRight: 0.12, jawOpen: 0.08 },
  nn: { jawOpen: 0.18, mouthPressLeft: 0.12, mouthPressRight: 0.12 },
  RR: { mouthFunnel: 0.35, mouthPucker: 0.35, jawOpen: 0.15 },
  aa: { jawOpen: 0.52, mouthStretchLeft: 0.1, mouthStretchRight: 0.1, mouthLowerDownLeft: 0.15, mouthLowerDownRight: 0.15 },
  E: { jawOpen: 0.26, mouthSmileLeft: 0.3, mouthSmileRight: 0.3, mouthStretchLeft: 0.2, mouthStretchRight: 0.2, mouthUpperUpLeft: 0.1, mouthUpperUpRight: 0.1 },
  I: { jawOpen: 0.15, mouthSmileLeft: 0.5, mouthSmileRight: 0.5, mouthStretchLeft: 0.25, mouthStretchRight: 0.25 },
  O: { jawOpen: 0.36, mouthFunnel: 0.6, mouthPucker: 0.3 },
  U: { jawOpen: 0.15, mouthPucker: 0.8, mouthFunnel: 0.4 },
};

/** Combine smoothed viseme weights (+ raw energy) into canonical ARKit values. */
export function visemesToArkit(
  weights: Record<VisemeName, number>,
  energy: number,
  jawFromEnergy: number,
  out: Record<string, number> = {}
): Record<string, number> {
  for (const name of VISEME_NAMES) {
    const w = weights[name];
    if (w <= 0.001) continue;
    const recipe = ARKIT_VISEME_RECIPES[name];
    for (const shape in recipe) {
      const v = recipe[shape as ArkitShape]!;
      out[shape] = (out[shape] ?? 0) + v * w;
    }
  }
  // The amplitude envelope is the most reliable signal we have; let the jaw follow
  // it regardless of which viseme won. This is what sells "in time with the voice".
  out.jawOpen = (out.jawOpen ?? 0) + energy * jawFromEnergy;
  return out;
}

/** Oculus/RPM models: drive viseme_* targets directly. */
export function visemesToOculus(weights: Record<VisemeName, number>, out: Record<string, number> = {}): Record<string, number> {
  for (const name of VISEME_NAMES) out[`viseme_${name}`] = weights[name];
  return out;
}

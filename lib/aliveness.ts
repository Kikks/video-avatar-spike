/**
 * Procedural "aliveness" layer: blink, eye saccades, breathing, head sway and a
 * listening posture. Independent of speech. Pure numbers in, pure numbers out; the
 * Avatar component applies them to morph targets and node transforms.
 */
import type { ArkitShape } from "./morphs";

export type AlivenessSettings = {
  enabled: boolean;
  blink: boolean;
  saccades: boolean;
  breathing: boolean;
  headSway: boolean;
  listening: boolean;
  /** Global multiplier on motion amplitude (0..1). */
  intensity: number;
  /** prefers-reduced-motion: damp amplitudes and slow the random events. */
  reducedMotion: boolean;
};

export const DEFAULT_ALIVENESS_SETTINGS: AlivenessSettings = {
  enabled: true,
  blink: true,
  saccades: true,
  breathing: true,
  headSway: true,
  listening: true,
  intensity: 1,
  reducedMotion: false,
};

export type AlivenessOutput = {
  morphs: Partial<Record<ArkitShape, number>>;
  /** Euler offsets (radians) for the head/bust group: [pitch x, yaw y, roll z]. */
  headRotation: [number, number, number];
  /** Eye-ball rotation (radians): [pitch x, yaw y]. */
  eyeRotation: [number, number];
  /** Breathing phase 0..1 (0 = exhaled, 1 = inhaled). */
  breath: number;
  /** 0..1 eased "attentive listening" amount. */
  listeningAmount: number;
  blink: number;
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cheap smooth 1-D noise in [-1, 1]. */
function noise(x: number): number {
  return Math.sin(x) * 0.5 + Math.sin(x * 2.3 + 1.7) * 0.3 + Math.sin(x * 4.1 + 0.4) * 0.2;
}

const easeOutQuad = (p: number) => 1 - (1 - p) * (1 - p);
const easeInOutSine = (p: number) => -(Math.cos(Math.PI * p) - 1) / 2;
const expDamp = (dt: number, speed: number) => 1 - Math.exp(-dt * speed);

const BREATHS_PER_MINUTE = 14;
const SACCADE_MAX_YAW = 0.12;
const SACCADE_MAX_PITCH = 0.07;

export class Aliveness {
  settings: AlivenessSettings = { ...DEFAULT_ALIVENESS_SETTINGS };
  readonly out: AlivenessOutput = {
    morphs: {},
    headRotation: [0, 0, 0],
    eyeRotation: [0, 0],
    breath: 0.5,
    listeningAmount: 0,
    blink: 0,
  };

  private t = 0;
  private rng: () => number;
  private phases: number[];

  // blink state
  private nextBlinkAt = 1.2;
  private blinkStartedAt = -1;
  private blinkDuration = 0.13;
  private pendingDoubleBlink = false;

  // gaze state
  private gazeYaw = 0;
  private gazePitch = 0;
  private gazeTargetYaw = 0;
  private gazeTargetPitch = 0;
  private nextSaccadeAt = 0.8;

  // posture state
  private listeningTarget = 0;
  private listening = 0;
  private speaking = false;
  private microBrow = 0;

  constructor(seed = 1337) {
    this.rng = mulberry32(seed);
    this.phases = [this.rng() * 100, this.rng() * 100, this.rng() * 100, this.rng() * 100];
  }

  setListening(on: boolean) {
    this.listeningTarget = on ? 1 : 0;
  }
  setSpeaking(on: boolean) {
    this.speaking = on;
  }

  update(dt: number): AlivenessOutput {
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const s = this.settings;
    const o = this.out;
    const on = s.enabled;
    const amp = (on ? s.intensity : 0) * (s.reducedMotion ? 0.35 : 1);
    const slow = s.reducedMotion ? 2 : 1;
    const m: Partial<Record<ArkitShape, number>> = {};

    // --- blink: random interval 2-6 s, 100-150 ms, occasional double blink ---
    let blink = 0;
    if (on && s.blink) {
      if (this.blinkStartedAt < 0 && this.t >= this.nextBlinkAt) {
        this.blinkStartedAt = this.t;
        this.blinkDuration = 0.1 + this.rng() * 0.05;
      }
      if (this.blinkStartedAt >= 0) {
        const p = (this.t - this.blinkStartedAt) / this.blinkDuration;
        if (p >= 1) {
          this.blinkStartedAt = -1;
          if (!this.pendingDoubleBlink && this.rng() < 0.15) {
            this.pendingDoubleBlink = true;
            this.nextBlinkAt = this.t + 0.12 + this.rng() * 0.1;
          } else {
            this.pendingDoubleBlink = false;
            this.nextBlinkAt = this.t + (2 + this.rng() * 4) * (s.reducedMotion ? 1 : 1);
          }
        } else {
          // close fast (first 40 %), open slower
          blink = p < 0.4 ? easeOutQuad(p / 0.4) : 1 - easeInOutSine((p - 0.4) / 0.6);
        }
      }
    } else {
      this.blinkStartedAt = -1;
    }
    o.blink = blink;
    m.eyeBlinkLeft = blink;
    m.eyeBlinkRight = blink;

    // --- saccades: quick darts, mostly returning to camera ---
    if (on && s.saccades) {
      if (this.t >= this.nextSaccadeAt) {
        if (this.rng() < 0.65) {
          this.gazeTargetYaw = 0;
          this.gazeTargetPitch = 0;
        } else {
          this.gazeTargetYaw = (this.rng() * 2 - 1) * SACCADE_MAX_YAW;
          this.gazeTargetPitch = (this.rng() * 2 - 1) * SACCADE_MAX_PITCH;
        }
        this.nextSaccadeAt = this.t + (0.7 + this.rng() * 2.6) * slow;
      }
    } else {
      this.gazeTargetYaw = 0;
      this.gazeTargetPitch = 0;
    }
    const gazeAlpha = expDamp(dt, 28); // saccades are fast
    this.gazeYaw += (this.gazeTargetYaw - this.gazeYaw) * gazeAlpha;
    this.gazePitch += (this.gazeTargetPitch - this.gazePitch) * gazeAlpha;
    const gy = this.gazeYaw * amp;
    const gp = this.gazePitch * amp;
    // ARKit eye-look shapes (move the lids/skin); the eye meshes are rotated separately.
    const lookRight = Math.max(0, gy) / SACCADE_MAX_YAW; // toward the character's left (+x)
    const lookLeft = Math.max(0, -gy) / SACCADE_MAX_YAW;
    m.eyeLookOutLeft = lookRight * 0.6;
    m.eyeLookInRight = lookRight * 0.6;
    m.eyeLookInLeft = lookLeft * 0.6;
    m.eyeLookOutRight = lookLeft * 0.6;
    const lookUp = Math.max(0, gp) / SACCADE_MAX_PITCH;
    const lookDown = Math.max(0, -gp) / SACCADE_MAX_PITCH;
    m.eyeLookUpLeft = lookUp * 0.5;
    m.eyeLookUpRight = lookUp * 0.5;
    m.eyeLookDownLeft = lookDown * 0.5;
    m.eyeLookDownRight = lookDown * 0.5;
    o.eyeRotation = [-gp, gy];

    // --- breathing: ~14 cycles / minute ---
    const breath = on && s.breathing ? (Math.sin(this.t * 2 * Math.PI * (BREATHS_PER_MINUTE / 60)) + 1) / 2 : 0.5;
    o.breath = 0.5 + (breath - 0.5) * (s.reducedMotion ? 0.5 : 1);

    // --- listening posture ---
    this.listening += ((on && s.listening ? this.listeningTarget : 0) - this.listening) * expDamp(dt, 3.5);
    const L = this.listening * amp;
    o.listeningAmount = L;

    // --- head sway: slow low-amplitude noise on all three axes + posture ---
    const swayAmp = (on && s.headSway ? 0.02 : 0) * amp;
    const speakBoost = this.speaking ? 1.35 : 1;
    const p = this.phases;
    const pitch = noise(this.t * 0.11 + p[0]) * swayAmp * speakBoost + L * 0.045 + (o.breath - 0.5) * 0.006;
    const yaw = noise(this.t * 0.08 + p[1]) * swayAmp * 1.3 * speakBoost + gy * 0.12 - L * 0.03;
    const roll = noise(this.t * 0.06 + p[2]) * swayAmp * 0.8 + L * 0.085;
    o.headRotation = [pitch, yaw, roll];

    // --- micro-expressions: resting warmth, attentive brows ---
    this.microBrow = (noise(this.t * 0.21 + p[3]) + 1) / 2;
    m.browInnerUp = (L * 0.35 + this.microBrow * 0.06) * (on ? 1 : 0);
    m.browOuterUpLeft = L * 0.2;
    m.browOuterUpRight = L * 0.2;
    m.mouthSmileLeft = (0.07 + L * 0.08) * (on ? 1 : 0);
    m.mouthSmileRight = (0.07 + L * 0.08) * (on ? 1 : 0);
    m.cheekSquintLeft = L * 0.06;
    m.cheekSquintRight = L * 0.06;
    m.eyeWideLeft = L * 0.08;
    m.eyeWideRight = L * 0.08;

    o.morphs = m;
    return o;
  }
}

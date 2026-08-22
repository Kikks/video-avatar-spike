/**
 * Shared, non-secret configuration. Safe to import from client and server.
 * The OpenAI API key is NEVER referenced here.
 */

/** Hard cap on session length (client and server both enforce this). */
export const SESSION_CAP_MS = 5 * 60 * 1000;

/** Human label for the cap, e.g. "5 minutes" / "45 seconds". */
export function sessionCapLabel(ms: number = SESSION_CAP_MS): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)} seconds`;
  const mins = Math.round(ms / 60_000);
  return `${mins} minute${mins === 1 ? "" : "s"}`;
}

/** Grace period the server adds before force-hanging-up a call (covers clock skew / teardown). */
export const SERVER_HANGUP_GRACE_MS = 15 * 1000;

/** Ephemeral client secret lifetime: only needs to cover the connect handshake. */
export const CLIENT_SECRET_TTL_SECONDS = 120;

/** Rate limit for minting sessions: N per IP per window. */
export const SESSION_RATE_LIMIT = { max: 10, windowMs: 60 * 60 * 1000 };

/**
 * Realtime model. Verified against the live docs on 2026-08-22:
 * `gpt-realtime-mini` is the documented mini-tier alias and currently points at
 * `gpt-realtime-mini-2025-12-15`. Override with REALTIME_MODEL (server only).
 */
export const DEFAULT_REALTIME_MODEL = "gpt-realtime-mini";

/**
 * Cheap text model for post-session evaluation (never the realtime model).
 * gpt-4.1-mini, not gpt-5-mini: the gpt-5 family returned
 * "Your organization must be verified to use the model" on the account used for this
 * spike, and an evaluation that 502s is worse than one costing $0.0004 more.
 * Override with EVAL_MODEL (server only).
 */
export const DEFAULT_EVAL_MODEL = "gpt-4.1-mini";

/** Input transcription model (for capturing what the learner said). */
export const INPUT_TRANSCRIPTION_MODEL = "gpt-4o-mini-transcribe";

/**
 * Price table, USD per 1M tokens, from the OpenAI pricing page on 2026-08-22.
 * These are the ASSUMPTIONS behind every cost number shown in the debug panel.
 * Edit here (or in the debug panel) to re-run the business case.
 */
export const PRICING = {
  realtimeMini: {
    textInput: 0.6,
    textInputCached: 0.06,
    textOutput: 2.4,
    audioInput: 10.0,
    audioInputCached: 0.3,
    audioOutput: 20.0,
  },
  /** gpt-realtime (full tier), for comparison only */
  realtimeFull: {
    textInput: 4.0,
    textInputCached: 0.4,
    textOutput: 16.0,
    audioInput: 32.0,
    audioInputCached: 0.4,
    audioOutput: 64.0,
  },
  /** gpt-4o-mini-transcribe, USD per minute of audio */
  inputTranscriptionPerMinute: 0.003,
  /** gpt-4.1-mini text pricing, USD per 1M tokens */
  evalModel: { input: 0.4, output: 1.6 },
} as const;

/** Rough token rates quoted by OpenAI for realtime audio (used only for projections, not billing). */
export const AUDIO_TOKENS_PER_SECOND = { input: 10, output: 20 } as const;

/**
 * Avatar registry. The morph-mapping layer (lib/morphs.ts) accepts ARKit and Oculus
 * viseme conventions, so models from different pipelines drop in without code changes.
 * Switch between them live in the debug panel.
 */
export type AvatarDef = {
  id: string;
  label: string;
  url: string;
  /** True when the GLB already includes shoulders/torso; false adds a procedural bust. */
  hasBody: boolean;
  /** Shown in the debug panel. Licence is the gating question for production, not looks. */
  note: string;
};

export const AVATARS: AvatarDef[] = [
  {
    id: "rocketbox-f01",
    label: "RocketBox — Ada (MIT)",
    url: "/avatars/rocketbox-f01.glb",
    hasBody: true,
    note: "Microsoft RocketBox, MIT. 15 Oculus visemes + ARKit 52 + 48 FACS units. 1.0 MB.",
  },
  {
    id: "rocketbox-m12",
    label: "RocketBox — Kene (MIT)",
    url: "/avatars/rocketbox-m12.glb",
    hasBody: true,
    note: "Microsoft RocketBox, MIT. Business dress. Same 15-viseme rig. 624 KB — lightest here.",
  },
  {
    id: "rocketbox-fp02",
    label: "RocketBox — Zola (MIT)",
    url: "/avatars/rocketbox-fp02.glb",
    hasBody: true,
    note: "Microsoft RocketBox, MIT. Natural hair (alpha-cutout). Same 15-viseme rig. 1.2 MB.",
  },
  {
    id: "rocketbox-m10",
    label: "RocketBox — Ravi (MIT)",
    url: "/avatars/rocketbox-m10.glb",
    hasBody: true,
    note: "Microsoft RocketBox, MIT. Same 15-viseme rig. 888 KB.",
  },
  {
    id: "rpm-brunette",
    label: "Ready Player Me — stylised",
    url: "/avatars/rpm-brunette.glb",
    hasBody: true,
    note: "15 authored Oculus visemes + ARKit 52. CC BY-NC 4.0 — NON-COMMERCIAL, spike only.",
  },
  {
    id: "vroid-anime",
    label: "VRoid — anime, exaggerated mouths",
    url: "/avatars/vroid-anime.glb",
    hasBody: true,
    note: "Five Japanese vowel mouths (A/I/U/E/O), hugely exaggerated. Closes lips on P/B/M. VRoid terms, not CC0.",
  },
  {
    id: "mpfb-cc0",
    label: "MPFB / MakeHuman — CC0",
    url: "/avatars/mpfb-cc0.glb",
    hasBody: true,
    note: "ARKit 52 + 14 visemes. CC0 / CC-BY. Heaviest at 83.7k triangles.",
  },
  {
    id: "facecap",
    label: "Face Cap scan — ARKit only (baseline)",
    url: "/avatars/facecap.glb",
    hasBody: false,
    note: "three.js sample scan. No visemes; mouth synthesised from ARKit. jawOpen 19.7% vs lip shapes ~5% — reads as a hinge. Licence unresolved.",
  },
];

export const DEFAULT_AVATAR_ID = AVATARS[0].id;

export function getAvatar(id: string): AvatarDef {
  return AVATARS.find((a) => a.id === id) ?? AVATARS[0];
}

/** @deprecated kept so older imports keep compiling */
export const AVATAR_URL = AVATARS[1].url;

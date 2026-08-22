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

/**
 * Local clips for driving the lipsync pipeline with no API session. The OpenAI TTS ones
 * are what you should judge by: macOS `say` is flat and robotic, which makes the mouth
 * look worse than it is and hides timing problems. They are kept for comparison.
 */
export type TestClip = {
  id: string;
  label: string;
  url: string;
  note: string;
  /**
   * What the clip actually says. Lets "text" mode be exercised offline: a live session
   * gets this from response.output_audio_transcript.delta, and here we already know it.
   */
  transcript?: string;
};

export const TEST_CLIPS: TestClip[] = [
  {
    id: "verse-narrator",
    label: "TTS · calibration (verse)",
    url: "/test/tts-verse-narrator.mp3",
    note: "40s. Deliberately walks every mouth shape: bilabials, sibilants, round/wide/open vowels, plosives. Use this one to judge.",
    transcript:
      "This recording exists to test lip synchronisation, so it deliberately works through a wide range of mouth shapes. Peter picked a peck of pickled peppers, pressing both lips firmly together. She sells seashells by the seashore, a sibilant stretch of sustained fricatives. Round vowels follow: who knew, too soon, blue moon, good food. Then the wide ones: see me eat these evenly, keeping the lips spread. Open vowels next: father parked the car, and the harsh alarm sounded. Finally some plosives to close on: bad dog, big bag, quick kick, top tap.",
  },
  { id: "coral-support", label: "TTS · warm agent (coral)", url: "/test/tts-coral-support.mp3", note: "34s. Upbeat contact-centre agent.",
    transcript:
      "Hi there, thanks so much for holding, I really appreciate your patience. I've pulled up your account now and I can see exactly what happened with that order. It looks like the payment went through on Tuesday, but the warehouse flagged it for a stock check, and unfortunately nobody followed up after that. That's on us, and I'm sorry you've had to chase it. Here's what I'd like to do. I'm going to release it right now, mark it as priority dispatch, and email you a tracking number before we hang up. Does that work for you, or would you rather I arrange a refund instead?" },
  { id: "ash-frustrated", label: "TTS · frustrated (ash)", url: "/test/tts-ash-frustrated.mp3", note: "37s. Clipped, sharp consonants, rising frustration.",
    transcript:
      "No, look, I've explained this three times already. The internet drops out every single evening, right around seven, and it stays down until about eleven. I work from home. I've missed two client calls this week because of it. The first person I spoke to promised an engineer would come out on Thursday. Nobody came. The second one told me it had been escalated, whatever that means, and I've heard absolutely nothing since. So please don't ask me to restart the router again. I need somebody to actually take ownership of this and tell me what happens next." },
  { id: "cedar-exec", label: "TTS · exec (cedar)", url: "/test/tts-cedar-exec.mp3", note: "31s. Low register, deliberate pacing.",
    transcript:
      "Right, you've got about two minutes, so let's make them count. We run roughly sixty vehicles out of two depots, and dispatch is still coordinated on spreadsheets and a group chat, which works until it doesn't. Where it hurts is the last mile. We're seeing maybe a dozen late deliveries a week, and two of our retail contracts carry penalty clauses, so that comes straight off the margin. We did trial a tracking app about eighteen months ago. The drivers hated it, adoption collapsed inside a month, and I'm not putting them through that again without a very good reason. So tell me what's different about yours." },
  { id: "sage-newhire", label: "TTS · easy-going (sage)", url: "/test/tts-sage-newhire.mp3", note: "38s. Relaxed and conversational.",
    transcript:
      "Oh hi, yes, hopefully you can help me with something small. I ordered a pair of running shoes last week, size forty-three, and the tracking page has just been saying processing ever since. It's not urgent exactly, but I'm travelling next Wednesday and I'd hate for it to turn up while I'm away and end up sitting in a depot somewhere. So really I just wanted to check whether it's actually shipped yet, and roughly when it might arrive. And if it looks like it'll be close, is there any way to hold it until I'm back? No rush, take your time." },
  { id: "say-sample", label: "macOS say (original)", url: "/test/sample.m4a", note: "17s. Flat and robotic — kept for comparison only." },
  { id: "say-l2", label: "macOS say · learner line", url: "/test/l2.m4a", note: "9s." },
];

export const DEFAULT_TEST_CLIP_ID = TEST_CLIPS[0].id;

export function getAvatar(id: string): AvatarDef {
  return AVATARS.find((a) => a.id === id) ?? AVATARS[0];
}

/** @deprecated kept so older imports keep compiling */
export const AVATAR_URL = AVATARS[1].url;

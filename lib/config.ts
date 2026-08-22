/**
 * Shared, non-secret configuration. Safe to import from client and server.
 * The OpenAI API key is NEVER referenced here.
 */

/** Hard cap on session length (client and server both enforce this). */
export const SESSION_CAP_MS = 5 * 60 * 1000;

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

/** Cheap text model for post-session evaluation. Override with EVAL_MODEL (server only). */
export const DEFAULT_EVAL_MODEL = "gpt-5-mini";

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
  /** gpt-5-mini text pricing, USD per 1M tokens */
  evalModel: { input: 0.25, output: 2.0 },
} as const;

/** Rough token rates quoted by OpenAI for realtime audio (used only for projections, not billing). */
export const AUDIO_TOKENS_PER_SECOND = { input: 10, output: 20 } as const;

export const AVATAR_URL = "/avatars/facecap.glb";

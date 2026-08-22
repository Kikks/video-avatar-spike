/**
 * Session instrumentation: FPS, latency, bytes, usage-based cost, and a JSON
 * summary you can paste into a review. One module-level instance; reset per session.
 */
import { AUDIO_TOKENS_PER_SECOND, PRICING, SESSION_CAP_MS } from "./config";
import type { QualityTier } from "./deviceTier";
import type { RealtimeServerEvent, WebRtcByteStats } from "./realtime";

export type LatencySample = {
  index: number;
  /** performance.now() when input_audio_buffer.speech_stopped arrived */
  userStoppedAt: number;
  /** speech_stopped -> output_audio_buffer.started (server says first audio sent) */
  eventMs: number | null;
  /** speech_stopped -> first audible energy on the remote track (what the user hears) */
  audibleMs: number | null;
  responseId: string | null;
};

export type UsageTotals = {
  responses: number;
  textInput: number;
  textInputCached: number;
  audioInput: number;
  audioInputCached: number;
  textOutput: number;
  audioOutput: number;
};

export type CostBreakdown = {
  realtimeUsd: number;
  transcriptionUsd: number;
  evaluationUsd: number;
  totalUsd: number;
  elapsedMinutes: number;
  perMinuteUsd: number | null;
  /** Same usage priced at the full-tier gpt-realtime rates, for comparison. */
  realtimeFullTierUsd: number;
  assumptions: string[];
};

export type FpsSnapshot = {
  current: number;
  mean: number;
  min: number;
  max: number;
  p5: number;
  samples: number;
  histogram: Record<string, number>;
};

export type AssetBytes = {
  glb: {
    name: string;
    transferBytes: number;
    encodedBytes: number;
    decodedBytes: number;
    durationMs: number;
    fromCache: boolean;
  } | null;
  scriptsAndCssBytes: number;
  documentBytes: number;
  otherBytes: number;
  totalBytes: number;
  resourceCount: number;
};

export type SessionSummary = {
  generatedAt: string;
  sessionId: string;
  scenarioId: string | null;
  tier: QualityTier | null;
  deviceProfile: unknown;
  timings: {
    coldLoadToFirstFrameMs: number | null;
    glbDownloadMs: number | null;
    glbDecodeMs: number | null;
    connectMs: number | null;
    connectPhasesMs: Record<string, number>;
    sessionDurationMs: number | null;
    endReason: string | null;
    sessionCapMs: number;
  };
  latency: {
    samples: LatencySample[];
    medianEventMs: number | null;
    medianAudibleMs: number | null;
    p90AudibleMs: number | null;
  };
  fps: FpsSnapshot;
  bytes: {
    assets: AssetBytes;
    webrtc: WebRtcByteStats | null;
    audioBytesPerMinute: number | null;
    transportBytesPerMinute: number | null;
  };
  usage: UsageTotals & { userSpeechSeconds: number };
  cost: CostBreakdown;
  eventCounts: Record<string, number>;
  errors: { at: number; message: string }[];
};

const FPS_BUCKETS = ["<15", "15-24", "24-30", "30-45", "45-60", "60+"] as const;

function bucketFor(fps: number): (typeof FPS_BUCKETS)[number] {
  if (fps < 15) return "<15";
  if (fps < 24) return "15-24";
  if (fps < 30) return "24-30";
  if (fps < 45) return "30-45";
  if (fps < 60) return "45-60";
  return "60+";
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

function emptyUsage(): UsageTotals {
  return { responses: 0, textInput: 0, textInputCached: 0, audioInput: 0, audioInputCached: 0, textOutput: 0, audioOutput: 0 };
}

export class Metrics {
  sessionId = "";
  scenarioId: string | null = null;
  tier: QualityTier | null = null;
  deviceProfile: unknown = null;

  firstFrameAt: number | null = null;
  glbDecodeMs: number | null = null;
  sessionStartedAt: number | null = null;
  connectedAt: number | null = null;
  /** Per-phase connect timings from RealtimeClient. */
  connectPhases: Record<string, number> = {};
  endedAt: number | null = null;
  endReason: string | null = null;

  latency: LatencySample[] = [];
  private pending: LatencySample | null = null;

  usage: UsageTotals = emptyUsage();
  userSpeechMs = 0;
  private speechStartMs: number | null = null;
  evaluationUsage: { inputTokens: number; outputTokens: number; model: string } | null = null;

  webrtc: WebRtcByteStats | null = null;
  eventCounts: Record<string, number> = {};
  errors: { at: number; message: string }[] = [];

  /** Live pricing table (editable from the debug panel). */
  pricing: Record<
    | "textInput"
    | "textInputCached"
    | "textOutput"
    | "audioInput"
    | "audioInputCached"
    | "audioOutput"
    | "inputTranscriptionPerMinute"
    | "evalInput"
    | "evalOutput",
    number
  > = {
    ...PRICING.realtimeMini,
    inputTranscriptionPerMinute: PRICING.inputTranscriptionPerMinute,
    evalInput: PRICING.evalModel.input,
    evalOutput: PRICING.evalModel.output,
  };

  // fps
  private frameCount = 0;
  private bucketStartedAt = 0;
  private fpsSamples: number[] = [];
  private fpsCurrent = 0;
  private histogram: Record<string, number> = Object.fromEntries(FPS_BUCKETS.map((b) => [b, 0]));

  reset() {
    this.sessionId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    this.scenarioId = null;
    this.sessionStartedAt = null;
    this.connectedAt = null;
    this.connectPhases = {};
    this.endedAt = null;
    this.endReason = null;
    this.latency = [];
    this.pending = null;
    this.usage = emptyUsage();
    this.userSpeechMs = 0;
    this.speechStartMs = null;
    this.evaluationUsage = null;
    this.webrtc = null;
    this.eventCounts = {};
    this.errors = [];
    this.fpsSamples = [];
    this.frameCount = 0;
    this.bucketStartedAt = 0;
    this.histogram = Object.fromEntries(FPS_BUCKETS.map((b) => [b, 0]));
  }

  startSession(scenarioId: string, tier: QualityTier, deviceProfile: unknown) {
    this.reset();
    this.scenarioId = scenarioId;
    this.tier = tier;
    this.deviceProfile = deviceProfile;
    this.sessionStartedAt = performance.now();
  }
  markConnected() {
    this.connectedAt = performance.now();
  }
  endSession(reason: string) {
    if (this.endedAt === null) {
      this.endedAt = performance.now();
      this.endReason = reason;
    }
  }

  // --- rendering ---------------------------------------------------------------
  markFrame(now: number) {
    if (this.firstFrameAt === null) this.firstFrameAt = now;
    if (this.bucketStartedAt === 0) this.bucketStartedAt = now;
    this.frameCount++;
    const elapsed = now - this.bucketStartedAt;
    if (elapsed >= 1000) {
      const fps = (this.frameCount * 1000) / elapsed;
      this.fpsCurrent = fps;
      // Only keep samples while a session is live, so idle tabs do not skew the distribution.
      if (this.sessionStartedAt !== null && this.endedAt === null) {
        this.fpsSamples.push(fps);
        if (this.fpsSamples.length > 900) this.fpsSamples.shift();
        this.histogram[bucketFor(fps)]++;
      }
      this.frameCount = 0;
      this.bucketStartedAt = now;
    }
  }

  fpsSnapshot(): FpsSnapshot {
    const s = this.fpsSamples;
    const mean = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
    return {
      current: this.fpsCurrent,
      mean,
      min: s.length ? Math.min(...s) : 0,
      max: s.length ? Math.max(...s) : 0,
      p5: percentile(s, 5) ?? 0,
      samples: s.length,
      histogram: { ...this.histogram },
    };
  }

  // --- realtime events -----------------------------------------------------------
  onServerEvent(ev: RealtimeServerEvent, at: number) {
    this.eventCounts[ev.type] = (this.eventCounts[ev.type] ?? 0) + 1;
    switch (ev.type) {
      case "input_audio_buffer.speech_started": {
        this.speechStartMs = typeof ev.audio_start_ms === "number" ? ev.audio_start_ms : null;
        break;
      }
      case "input_audio_buffer.speech_stopped": {
        if (this.speechStartMs !== null && typeof ev.audio_end_ms === "number") {
          this.userSpeechMs += Math.max(0, ev.audio_end_ms - this.speechStartMs);
        }
        this.speechStartMs = null;
        const sample: LatencySample = {
          index: this.latency.length + 1,
          userStoppedAt: at,
          eventMs: null,
          audibleMs: null,
          responseId: null,
        };
        this.latency.push(sample);
        if (this.latency.length > 200) this.latency.shift();
        this.pending = sample;
        break;
      }
      case "output_audio_buffer.started": {
        if (this.pending && this.pending.eventMs === null) {
          this.pending.eventMs = at - this.pending.userStoppedAt;
          this.pending.responseId = typeof ev.response_id === "string" ? ev.response_id : null;
          if (this.pending.audibleMs !== null) this.pending = null;
        }
        break;
      }
      case "response.done": {
        const usage = (ev.response as { usage?: Record<string, unknown> } | undefined)?.usage;
        if (usage) this.addUsage(usage);
        break;
      }
      case "error": {
        const e = ev.error as { message?: string } | undefined;
        this.errors.push({ at, message: e?.message ?? JSON.stringify(ev).slice(0, 200) });
        break;
      }
    }
  }

  /** Called by the lipsync driver when the remote track becomes audible after silence. */
  markAudible(at: number) {
    if (this.pending && this.pending.audibleMs === null && at >= this.pending.userStoppedAt) {
      this.pending.audibleMs = at - this.pending.userStoppedAt;
      if (this.pending.eventMs !== null) this.pending = null;
    }
  }

  private addUsage(usage: Record<string, unknown>) {
    const u = this.usage;
    const inDet = (usage.input_token_details ?? {}) as Record<string, unknown>;
    const outDet = (usage.output_token_details ?? {}) as Record<string, unknown>;
    const cachedDet = (inDet.cached_tokens_details ?? {}) as Record<string, unknown>;
    const textIn = num(inDet.text_tokens);
    const audioIn = num(inDet.audio_tokens);
    const cachedText = num(cachedDet.text_tokens);
    const cachedAudio = num(cachedDet.audio_tokens);
    u.responses++;
    u.textInput += Math.max(0, textIn - cachedText);
    u.textInputCached += cachedText;
    u.audioInput += Math.max(0, audioIn - cachedAudio);
    u.audioInputCached += cachedAudio;
    u.textOutput += num(outDet.text_tokens);
    u.audioOutput += num(outDet.audio_tokens);
    if (!inDet.text_tokens && !inDet.audio_tokens) {
      // No breakdown: attribute everything to audio (worst case).
      u.audioInput += num(usage.input_tokens);
      u.audioOutput += num(usage.output_tokens);
    }
  }

  setEvaluationUsage(inputTokens: number, outputTokens: number, model: string) {
    this.evaluationUsage = { inputTokens, outputTokens, model };
  }

  // --- bytes ---------------------------------------------------------------------
  setWebRtcStats(stats: WebRtcByteStats | null) {
    if (stats) this.webrtc = stats;
  }

  assetBytes(): AssetBytes {
    const out: AssetBytes = {
      glb: null,
      scriptsAndCssBytes: 0,
      documentBytes: 0,
      otherBytes: 0,
      totalBytes: 0,
      resourceCount: 0,
    };
    if (typeof performance === "undefined") return out;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (nav) out.documentBytes = nav.transferSize || nav.encodedBodySize || 0;
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    for (const r of resources) {
      // Skip our own API calls and OpenAI traffic; WebRTC bytes are measured via getStats.
      if (r.name.includes("/api/") || r.name.includes("api.openai.com")) continue;
      out.resourceCount++;
      const bytes = r.transferSize || 0;
      if (r.name.endsWith(".glb")) {
        out.glb = {
          name: r.name.split("/").pop() ?? r.name,
          transferBytes: r.transferSize,
          encodedBytes: r.encodedBodySize,
          decodedBytes: r.decodedBodySize,
          durationMs: r.responseEnd - r.startTime,
          fromCache: r.transferSize === 0 && r.decodedBodySize > 0,
        };
      } else if (r.initiatorType === "script" || r.initiatorType === "link" || r.initiatorType === "css" || /\.(m?js|css)(\?|$)/.test(r.name)) {
        out.scriptsAndCssBytes += bytes;
      } else {
        out.otherBytes += bytes;
      }
    }
    out.totalBytes = out.documentBytes + out.scriptsAndCssBytes + out.otherBytes + (out.glb?.transferBytes ?? 0);
    return out;
  }

  // --- cost ---------------------------------------------------------------------
  elapsedMinutes(): number {
    const start = this.connectedAt ?? this.sessionStartedAt;
    if (start === null) return 0;
    const end = this.endedAt ?? performance.now();
    return Math.max(0, end - start) / 60000;
  }

  cost(): CostBreakdown {
    const p = this.pricing;
    const u = this.usage;
    const realtimeUsd =
      (u.textInput * p.textInput +
        u.textInputCached * p.textInputCached +
        u.audioInput * p.audioInput +
        u.audioInputCached * p.audioInputCached +
        u.textOutput * p.textOutput +
        u.audioOutput * p.audioOutput) /
      1e6;
    const f = PRICING.realtimeFull;
    const realtimeFullTierUsd =
      (u.textInput * f.textInput +
        u.textInputCached * f.textInputCached +
        u.audioInput * f.audioInput +
        u.audioInputCached * f.audioInputCached +
        u.textOutput * f.textOutput +
        u.audioOutput * f.audioOutput) /
      1e6;
    const transcriptionUsd = (this.userSpeechMs / 60000) * p.inputTranscriptionPerMinute;
    const evaluationUsd = this.evaluationUsage
      ? (this.evaluationUsage.inputTokens * p.evalInput + this.evaluationUsage.outputTokens * p.evalOutput) / 1e6
      : 0;
    const totalUsd = realtimeUsd + transcriptionUsd + evaluationUsd;
    const elapsedMinutes = this.elapsedMinutes();
    return {
      realtimeUsd,
      transcriptionUsd,
      evaluationUsd,
      totalUsd,
      elapsedMinutes,
      perMinuteUsd: elapsedMinutes > 0.05 ? (realtimeUsd + transcriptionUsd) / elapsedMinutes : null,
      realtimeFullTierUsd,
      assumptions: [
        `Realtime usage priced from response.done usage events: text in $${p.textInput}/M (cached $${p.textInputCached}/M), audio in $${p.audioInput}/M (cached $${p.audioInputCached}/M), text out $${p.textOutput}/M, audio out $${p.audioOutput}/M (gpt-realtime-mini list prices, 2026-08-22).`,
        `Input transcription billed at $${p.inputTranscriptionPerMinute}/min of detected user speech (gpt-4o-mini-transcribe).`,
        `Evaluation priced at $${p.evalInput}/M in, $${p.evalOutput}/M out from the evaluate response usage.`,
        `Rough audio token rates for projections only: ~${AUDIO_TOKENS_PER_SECOND.input} in / ~${AUDIO_TOKENS_PER_SECOND.output} out tokens per second.`,
        "Excludes: bandwidth, hosting, and any OpenAI minimums. Usage-based, so it is accurate for this session, not a forecast.",
      ],
    };
  }

  // --- summary -------------------------------------------------------------------
  summary(): SessionSummary {
    const assets = this.assetBytes();
    const minutes = this.elapsedMinutes();
    const eventMs = this.latency.map((l) => l.eventMs).filter((v): v is number => v !== null);
    const audibleMs = this.latency.map((l) => l.audibleMs).filter((v): v is number => v !== null);
    return {
      generatedAt: new Date().toISOString(),
      sessionId: this.sessionId,
      scenarioId: this.scenarioId,
      tier: this.tier,
      deviceProfile: this.deviceProfile,
      timings: {
        coldLoadToFirstFrameMs: this.firstFrameAt,
        glbDownloadMs: assets.glb?.durationMs ?? null,
        glbDecodeMs: this.glbDecodeMs,
        connectMs:
          this.connectedAt !== null && this.sessionStartedAt !== null ? this.connectedAt - this.sessionStartedAt : null,
        connectPhasesMs: { ...this.connectPhases },
        sessionDurationMs:
          this.connectedAt !== null ? (this.endedAt ?? performance.now()) - this.connectedAt : null,
        endReason: this.endReason,
        sessionCapMs: SESSION_CAP_MS,
      },
      latency: {
        samples: this.latency,
        medianEventMs: median(eventMs),
        medianAudibleMs: median(audibleMs),
        p90AudibleMs: percentile(audibleMs, 90),
      },
      fps: this.fpsSnapshot(),
      bytes: {
        assets,
        webrtc: this.webrtc,
        audioBytesPerMinute:
          this.webrtc && minutes > 0.05 ? (this.webrtc.audioBytesReceived + this.webrtc.audioBytesSent) / minutes : null,
        transportBytesPerMinute:
          this.webrtc && minutes > 0.05 ? (this.webrtc.transportBytesReceived + this.webrtc.transportBytesSent) / minutes : null,
      },
      usage: { ...this.usage, userSpeechSeconds: this.userSpeechMs / 1000 },
      cost: this.cost(),
      eventCounts: { ...this.eventCounts },
      errors: [...this.errors],
    };
  }

  logAndDownload(download = true) {
    const summary = this.summary();
    console.log("[session summary]", JSON.stringify(summary, null, 2));
    if (download && typeof document !== "undefined") {
      const blob = new Blob([JSON.stringify(summary, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `avatar-session-${summary.sessionId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return summary;
  }
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export const metrics = new Metrics();

"use client";
/**
 * Orchestrates one roleplay session: realtime client, transcript, timers,
 * lipsync tap, metrics, and the end-of-session hand-off to evaluation.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { SESSION_CAP_MS } from "./config";
import type { DeviceProfile, QualityTier } from "./deviceTier";
import type { LipsyncDriver } from "./lipsync";
import { metrics } from "./metrics";
import {
  RealtimeClient,
  RealtimeFailure,
  type CloseReason,
  type ConnectionSnapshot,
  type RealtimeFailureCode,
  type RealtimeServerEvent,
} from "./realtime";
import { getScenario } from "./scenarios";

export type SessionPhase = "idle" | "connecting" | "live" | "ending" | "ended" | "error";

export type TranscriptEntry = {
  id: string;
  role: "user" | "assistant";
  text: string;
  final: boolean;
  /** ms since session start */
  at: number;
  interrupted?: boolean;
};

export type SessionError = {
  code: RealtimeFailureCode | "cap" | "unknown";
  title: string;
  message: string;
  detail?: string;
};

export type EndReason = "user" | "cap" | "failure";

export type SessionState = {
  phase: SessionPhase;
  scenarioId: string;
  connection: ConnectionSnapshot | null;
  transcript: TranscriptEntry[];
  error: SessionError | null;
  endReason: EndReason | null;
  startedAt: number | null;
  elapsedMs: number;
  userSpeaking: boolean;
  assistantSpeaking: boolean;
  /** Raw server event log (most recent last, capped) for the debug panel. */
  eventLog: { at: number; dir: "in" | "out"; type: string }[];
};

const FAILURE_TITLES: Record<RealtimeFailureCode, string> = {
  "mic-denied": "Microphone blocked",
  "mic-unavailable": "No microphone",
  "server-misconfigured": "Server not configured",
  "rate-limited": "Too many sessions",
  "secret-failed": "Could not start a session",
  "sdp-failed": "Could not connect to the character",
  "connect-timeout": "Connection timed out",
  "connection-failed": "Connection failed",
  "connection-dropped": "Connection lost",
};

const RECOVERY_HINTS: Record<RealtimeFailureCode, string> = {
  "mic-denied": "Allow microphone access for this site in your browser's address bar, then try again.",
  "mic-unavailable": "Plug in or enable a microphone and try again.",
  "server-misconfigured": "Add OPENAI_API_KEY to .env.local and restart the dev server.",
  "rate-limited": "Wait a little and try again.",
  "secret-failed": "Check the server log, then try again.",
  "sdp-failed": "Check your network (some corporate networks block WebRTC) and try again.",
  "connect-timeout": "Your network may be blocking WebRTC media. Try another network.",
  "connection-failed": "Your network may be blocking WebRTC media. Try another network.",
  "connection-dropped": "Your transcript so far is kept. Start a new session when your connection is back.",
};

export function describeFailure(f: RealtimeFailure): SessionError {
  return {
    code: f.code,
    title: FAILURE_TITLES[f.code],
    message: `${f.message} ${RECOVERY_HINTS[f.code]}`,
    detail: f.detail,
  };
}

export function useSession(opts: {
  scenarioId: string;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  lipsync: LipsyncDriver;
  tier: QualityTier;
  deviceProfile: DeviceProfile | null;
}) {
  const { scenarioId, audioRef, lipsync, tier, deviceProfile } = opts;
  const [state, setState] = useState<SessionState>(() => ({
    phase: "idle",
    scenarioId,
    connection: null,
    transcript: [],
    error: null,
    endReason: null,
    startedAt: null,
    elapsedMs: 0,
    userSpeaking: false,
    assistantSpeaking: false,
    eventLog: [],
  }));
  const clientRef = useRef<RealtimeClient | null>(null);
  const capTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const statsTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const currentAssistantItem = useRef<string | null>(null);
  const phaseRef = useRef<SessionPhase>("idle");

  const patch = useCallback((p: Partial<SessionState> | ((s: SessionState) => Partial<SessionState>)) => {
    setState((s) => {
      const next = typeof p === "function" ? p(s) : p;
      if (next.phase) phaseRef.current = next.phase;
      return { ...s, ...next };
    });
  }, []);

  // Keep scenarioId in state in sync while idle.
  useEffect(() => {
    if (phaseRef.current === "idle" || phaseRef.current === "ended" || phaseRef.current === "error") {
      patch({ scenarioId });
    }
  }, [scenarioId, patch]);

  const clearTimers = () => {
    if (capTimer.current) clearTimeout(capTimer.current);
    if (tickTimer.current) clearInterval(tickTimer.current);
    if (statsTimer.current) clearInterval(statsTimer.current);
    capTimer.current = null;
    tickTimer.current = null;
    statsTimer.current = null;
  };

  const logEvent = useCallback(
    (dir: "in" | "out", type: string) => {
      const at = startedAtRef.current ? performance.now() - startedAtRef.current : 0;
      patch((s) => ({ eventLog: [...s.eventLog.slice(-149), { at, dir, type }] }));
    },
    [patch]
  );

  const upsertTranscript = useCallback(
    (id: string, role: "user" | "assistant", update: (e: TranscriptEntry) => TranscriptEntry) => {
      patch((s) => {
        const idx = s.transcript.findIndex((e) => e.id === id);
        const at = startedAtRef.current ? performance.now() - startedAtRef.current : 0;
        if (idx === -1) {
          const base: TranscriptEntry = { id, role, text: "", final: false, at };
          return { transcript: [...s.transcript, update(base)] };
        }
        const next = [...s.transcript];
        next[idx] = update(next[idx]);
        return { transcript: next };
      });
    },
    [patch]
  );

  const handleServerEvent = useCallback(
    (ev: RealtimeServerEvent, at: number) => {
      metrics.onServerEvent(ev, at);
      logEvent("in", ev.type);
      switch (ev.type) {
        case "conversation.item.added":
        case "conversation.item.created": {
          const item = ev.item as { id?: string; role?: string; type?: string } | undefined;
          if (item?.id && item.type === "message" && item.role === "user") {
            upsertTranscript(item.id, "user", (e) => e);
          }
          break;
        }
        case "conversation.item.input_audio_transcription.delta": {
          const id = ev.item_id as string;
          const delta = (ev.delta as string) ?? "";
          upsertTranscript(id, "user", (e) => ({ ...e, text: e.text + delta }));
          break;
        }
        case "conversation.item.input_audio_transcription.completed": {
          const id = ev.item_id as string;
          const transcript = ((ev.transcript as string) ?? "").trim();
          upsertTranscript(id, "user", (e) => ({ ...e, text: transcript || e.text, final: true }));
          break;
        }
        case "conversation.item.input_audio_transcription.failed": {
          const id = ev.item_id as string;
          upsertTranscript(id, "user", (e) => ({ ...e, text: e.text || "[transcription failed]", final: true }));
          break;
        }
        case "response.output_item.added": {
          const item = ev.item as { id?: string; role?: string; type?: string } | undefined;
          if (item?.id && item.type === "message" && item.role === "assistant") {
            currentAssistantItem.current = item.id;
            upsertTranscript(item.id, "assistant", (e) => e);
          }
          break;
        }
        case "response.output_audio_transcript.delta": {
          const id = ev.item_id as string;
          currentAssistantItem.current = id;
          const delta = (ev.delta as string) ?? "";
          // Feed the character's own words to the lipsync driver. The API gives no phoneme
          // timings, but it does give the text — which is exactly the half (identity) that
          // spectral analysis gets wrong. Timing still comes from the audio.
          lipsync.textCursor.append(delta);
          upsertTranscript(id, "assistant", (e) => ({ ...e, text: e.text + delta }));
          break;
        }
        case "response.output_audio_transcript.done": {
          const id = ev.item_id as string;
          const transcript = (ev.transcript as string) ?? "";
          upsertTranscript(id, "assistant", (e) => ({ ...e, text: transcript || e.text, final: true }));
          break;
        }
        case "input_audio_buffer.speech_started":
          patch({ userSpeaking: true });
          break;
        case "input_audio_buffer.speech_stopped":
          patch({ userSpeaking: false });
          break;
        case "response.created":
          lipsync.textCursor.reset();
          break;
        case "output_audio_buffer.started":
          patch({ assistantSpeaking: true });
          break;
        case "output_audio_buffer.stopped":
          patch({ assistantSpeaking: false });
          break;
        case "output_audio_buffer.cleared": {
          lipsync.textCursor.reset();   // barge-in: the rest of that sentence is never spoken
          patch({ assistantSpeaking: false });
          const id = currentAssistantItem.current;
          if (id) upsertTranscript(id, "assistant", (e) => ({ ...e, interrupted: true }));
          break;
        }
        case "error": {
          const err = ev.error as { message?: string; code?: string } | undefined;
          // Non-fatal server errors (e.g. cancelling a finished response) are logged, not surfaced.
          console.warn("[realtime error]", err?.code, err?.message);
          break;
        }
      }
    },
    [logEvent, patch, upsertTranscript, lipsync]
  );

  const finish = useCallback(
    (reason: EndReason, error: SessionError | null) => {
      clearTimers();
      const client = clientRef.current;
      clientRef.current = null;
      const closeReason: CloseReason = reason === "failure" ? "failure" : reason;
      client?.close(closeReason);
      lipsync.detachSource();
      metrics.endSession(reason);
      patch({
        phase: error ? "error" : "ended",
        endReason: reason,
        error,
        userSpeaking: false,
        assistantSpeaking: false,
      });
    },
    [lipsync, patch]
  );

  const end = useCallback(() => {
    if (phaseRef.current !== "live" && phaseRef.current !== "connecting") return;
    patch({ phase: "ending" });
    finish("user", null);
  }, [finish, patch]);

  const start = useCallback(async () => {
    if (phaseRef.current === "connecting" || phaseRef.current === "live") return;
    const audioEl = audioRef.current;
    if (!audioEl) return;
    const scenario = getScenario(scenarioId);
    if (!scenario) return;

    // User gesture: create/resume the AudioContext now, before any awaits.
    lipsync.ensure();
    lipsync.onAudible = (at) => metrics.markAudible(at);

    metrics.startSession(scenarioId, tier, deviceProfile);
    startedAtRef.current = performance.now();
    currentAssistantItem.current = null;
    patch({
      phase: "connecting",
      scenarioId,
      transcript: [],
      error: null,
      endReason: null,
      startedAt: null,
      elapsedMs: 0,
      eventLog: [],
      connection: null,
      userSpeaking: false,
      assistantSpeaking: false,
    });

    const client = new RealtimeClient({
      scenarioId,
      audioElement: audioEl,
      onServerEvent: handleServerEvent,
      onClientEvent: (e) => logEvent("out", String(e.type)),
      onRemoteStream: (stream) => lipsync.attachStream(stream),
      onConnection: (snapshot) => patch({ connection: snapshot }),
      onFailure: (failure) => {
        if (clientRef.current !== client) return;
        finish("failure", describeFailure(failure));
      },
      onClosed: () => {},
    });
    clientRef.current = client;

    try {
      await client.connect();
    } catch (err) {
      if (clientRef.current !== client) return; // user cancelled during connect
      const failure = err instanceof RealtimeFailure ? err : new RealtimeFailure("secret-failed", String(err));
      finish("failure", describeFailure(failure));
      return;
    }
    if (clientRef.current !== client) return;

    Object.assign(metrics.connectPhases, client.phases);
    metrics.markConnected();
    const startedAt = performance.now();
    startedAtRef.current = startedAt;
    patch({ phase: "live", startedAt, elapsedMs: 0 });
    client.requestOpening(scenario.openingLine);

    capTimer.current = setTimeout(() => {
      if (clientRef.current !== client) return;
      finish("cap", null);
    }, SESSION_CAP_MS);
    tickTimer.current = setInterval(() => {
      patch({ elapsedMs: performance.now() - startedAt });
    }, 250);
    statsTimer.current = setInterval(() => {
      void client.getStats().then((s) => metrics.setWebRtcStats(s));
    }, 2000);
  }, [audioRef, deviceProfile, finish, handleServerEvent, lipsync, logEvent, patch, scenarioId, tier]);

  const reset = useCallback(() => {
    if (phaseRef.current === "live" || phaseRef.current === "connecting") return;
    patch({ phase: "idle", error: null, endReason: null, transcript: [], elapsedMs: 0, startedAt: null, eventLog: [], connection: null });
  }, [patch]);

  // Tear down on unmount / page hide so the mic never stays open.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && clientRef.current) {
        // Keep running in the background (the user may switch tabs briefly), but make
        // sure a page unload always closes the call.
      }
    };
    const onUnload = () => {
      clearTimers();
      clientRef.current?.close("unmount");
      clientRef.current = null;
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onUnload);
      onUnload();
    };
  }, []);

  return { state, start, end, reset, clientRef };
}

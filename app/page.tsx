"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AvatarLoadInfo, MaterialStyle } from "@/components/Avatar";
import { DebugPanel, type TierOverride } from "@/components/DebugPanel";
import { EvaluationReport } from "@/components/EvaluationReport";
import { SessionControls } from "@/components/SessionControls";
import { TranscriptPanel } from "@/components/TranscriptPanel";
import { Aliveness } from "@/lib/aliveness";
import { detectDeviceProfile, TIER_SETTINGS, type DeviceProfile, type QualityTier } from "@/lib/deviceTier";
import { AVATARS, DEFAULT_AVATAR_ID, getAvatar, TEST_CLIPS, DEFAULT_TEST_CLIP_ID } from "@/lib/config";
import type { EvaluationResponse } from "@/lib/evaluation";
import { LipsyncDriver } from "@/lib/lipsync";
import { metrics } from "@/lib/metrics";
import { DEFAULT_SCENARIO_ID, getScenario, SCENARIOS } from "@/lib/scenarios";
import { useSession } from "@/lib/useSession";

// The 3D scene is client-only and heavy; load it lazily so the page shell paints first.
const AvatarScene = dynamic(() => import("@/components/AvatarScene").then((m) => m.AvatarScene), {
  ssr: false,
  loading: () => <div className="stage-bg absolute inset-0" aria-hidden />,
});

type EvalState = { loading: boolean; result: EvaluationResponse | null; error: string | null };

export default function Page() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const testAudioRef = useRef<HTMLAudioElement | null>(null);
  const [scenarioId, setScenarioId] = useState(DEFAULT_SCENARIO_ID);
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile | null>(null);
  const [tierOverride, setTierOverride] = useState<TierOverride>("auto");
  const [materialStyle, setMaterialStyle] = useState<MaterialStyle>("stylised");
  const [avatarId, setAvatarId] = useState(DEFAULT_AVATAR_ID);
  const [clipId, setClipId] = useState(DEFAULT_TEST_CLIP_ID);
  const [debugOpen, setDebugOpen] = useState(false);
  const [avatarInfo, setAvatarInfo] = useState<AvatarLoadInfo | null>(null);
  const [evalState, setEvalState] = useState<EvalState>({ loading: false, result: null, error: null });
  const [testClipPlaying, setTestClipPlaying] = useState(false);

  const lipsync = useMemo(() => new LipsyncDriver(), []);
  const aliveness = useMemo(() => new Aliveness(), []);

  useEffect(() => {
    // One-time, client-only capability probe (WebGL renderer string, memory, cores).
    const profile = detectDeviceProfile();
    aliveness.settings.reducedMotion = profile.reducedMotion;
    if (process.env.NODE_ENV !== "production") {
      // Dev-only console handles: window.__lipsync.frame, window.__metrics.summary()
      Object.assign(window as unknown as Record<string, unknown>, { __lipsync: lipsync, __aliveness: aliveness, __metrics: metrics });
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional one-shot after mount
    setDeviceProfile(profile);
  }, [aliveness, lipsync]);

  const tier: QualityTier = tierOverride === "auto" ? (deviceProfile?.tier ?? "high") : tierOverride;
  const tierSettings = TIER_SETTINGS[tier];
  const scenario = getScenario(scenarioId) ?? SCENARIOS[0];
  const avatar = getAvatar(avatarId);
  const testClip = TEST_CLIPS.find((c) => c.id === clipId) ?? TEST_CLIPS[0];

  const session = useSession({ scenarioId, audioRef, lipsync, tier, deviceProfile });
  const { state } = session;

  // Posture follows the conversation.
  useEffect(() => {
    aliveness.setListening(state.userSpeaking);
  }, [state.userSpeaking, aliveness]);
  useEffect(() => {
    aliveness.setSpeaking(state.assistantSpeaking);
  }, [state.assistantSpeaking, aliveness]);

  // Debug panel shortcut: backtick.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "`" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setDebugOpen((o) => !o);
      }
      if (e.key === "Escape") setDebugOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Evaluation on session end.
  const requestEvaluation = useCallback(async () => {
    const lines = state.transcript
      .filter((e) => e.text.trim().length > 0)
      .map((e) => ({ role: e.role, text: e.text, interrupted: e.interrupted }));
    if (!lines.some((l) => l.role === "user")) {
      setEvalState({ loading: false, result: null, error: "You did not say anything the character could hear, so there is nothing to score yet." });
      return;
    }
    setEvalState({ loading: true, result: null, error: null });
    try {
      const res = await fetch("/api/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenarioId: state.scenarioId, transcript: lines }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<EvaluationResponse> & { error?: string; detail?: string };
      if (!res.ok || !body.evaluation) {
        setEvalState({ loading: false, result: null, error: `${body.error ?? `Request failed (${res.status}).`}${body.detail ? ` ${body.detail}` : ""}` });
        return;
      }
      metrics.setEvaluationUsage(body.usage?.inputTokens ?? 0, body.usage?.outputTokens ?? 0, body.model ?? "");
      setEvalState({ loading: false, result: body as EvaluationResponse, error: null });
    } catch (err) {
      setEvalState({ loading: false, result: null, error: `Could not reach the evaluation endpoint. ${String(err)}` });
    }
  }, [state.transcript, state.scenarioId]);

  const lastEvaluatedFor = useRef<string | null>(null);
  useEffect(() => {
    if (state.phase !== "ended" && state.phase !== "error") return;
    if (!state.startedAt) return; // never connected: nothing to evaluate
    const key = `${state.startedAt}`;
    if (lastEvaluatedFor.current === key) return;
    lastEvaluatedFor.current = key;
    metrics.logAndDownload(false);
    void requestEvaluation();
  }, [state.phase, state.startedAt, requestEvaluation]);

  const onNewSession = () => {
    setEvalState({ loading: false, result: null, error: null });
    session.reset();
  };

  // Local test clip: exercises the analyser → morph pipeline without the API.
  const toggleTestClip = () => {
    const el = testAudioRef.current;
    if (!el) return;
    if (testClipPlaying) {
      el.pause();
      el.currentTime = 0;
      lipsync.detachSource();
      setTestClipPlaying(false);
      return;
    }
    lipsync.ensure();
    lipsync.attachElement(el);
    // Feed the clip's known script to the text cursor, so "text" mode can be judged
    // offline exactly as it behaves live (where the script arrives as transcript deltas).
    lipsync.textCursor.reset();
    if (testClip.transcript) lipsync.textCursor.append(testClip.transcript);
    el.onended = () => {
      lipsync.detachSource();
      lipsync.textCursor.reset();
      setTestClipPlaying(false);
    };
    void el.play().then(() => setTestClipPlaying(true)).catch(() => setTestClipPlaying(false));
  };

  const live = state.phase === "live" || state.phase === "connecting" || state.phase === "ending";
  const showReport = (state.phase === "ended" || state.phase === "error") && !!state.startedAt;

  return (
    <main className="flex h-dvh flex-col">
      <header className="flex items-center justify-between px-4 py-3 sm:px-6">
        <div>
          <h1 className="text-base font-semibold tracking-tight">Practice room</h1>
          <p className="text-xs text-ink-3">Voice roleplay with a browser-rendered character · validation spike</p>
        </div>
        <button
          type="button"
          onClick={() => setDebugOpen((o) => !o)}
          className="rounded-md border border-line bg-paper px-2.5 py-1 text-xs text-ink-2 hover:bg-paper-2"
          aria-pressed={debugOpen}
        >
          Debug <span className="hidden text-ink-3 sm:inline">(`)</span>
        </button>
      </header>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,45dvh)_minmax(0,1fr)] gap-0 lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-1">
        {/* Stage */}
        <div className="relative min-h-0 overflow-hidden lg:rounded-r-3xl">
          <AvatarScene
            lipsync={lipsync}
            aliveness={aliveness}
            tier={tier}
            tierSettings={tierSettings}
            materialStyle={materialStyle}
            avatar={avatar}
            onAvatarLoaded={setAvatarInfo}
            className="absolute inset-0"
          />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between p-3 text-xs text-ink-2 sm:p-4">
            <span className="rounded-full bg-paper/70 px-2.5 py-1 backdrop-blur">{scenario.displayName}</span>
            {state.phase === "live" && (
              <span className="rounded-full bg-paper/70 px-2.5 py-1 backdrop-blur" aria-live="polite">
                {state.userSpeaking ? "Listening to you…" : state.assistantSpeaking ? "Speaking" : "Your turn"}
              </span>
            )}
          </div>
        </div>

        {/* Side panel */}
        <div className="flex min-h-0 flex-col border-t border-line bg-paper lg:border-t-0 lg:border-l">
          {live ? (
            <>
              <div className="border-b border-line px-4 py-3">
                <SessionControls
                  phase={state.phase}
                  scenarios={SCENARIOS}
                  scenarioId={scenarioId}
                  onScenarioChange={setScenarioId}
                  onStart={session.start}
                  onEnd={session.end}
                  elapsedMs={state.elapsedMs}
                />
              </div>
              <TranscriptPanel
                entries={state.transcript}
                characterName={scenario.displayName}
                userSpeaking={state.userSpeaking}
                assistantSpeaking={state.assistantSpeaking}
                live={state.phase === "live"}
                className="flex-1"
              />
            </>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
              {state.error && (
                <div className="mb-4 rounded-xl border border-clay/30 bg-clay-soft p-4" role="alert">
                  <p className="font-medium text-clay">{state.error.title}</p>
                  <p className="mt-1 text-sm text-ink-2">{state.error.message}</p>
                  {state.error.detail && <p className="mt-1 font-mono text-xs text-ink-3">{state.error.detail}</p>}
                </div>
              )}
              {showReport ? (
                <EvaluationReport
                  scenario={getScenario(state.scenarioId) ?? scenario}
                  transcript={state.transcript}
                  result={evalState.result}
                  loading={evalState.loading}
                  error={evalState.error}
                  onRetry={requestEvaluation}
                  onDownloadSummary={() => metrics.logAndDownload(true)}
                  onNewSession={onNewSession}
                  endReason={state.endReason}
                />
              ) : (
                <SessionControls
                  phase={state.phase}
                  scenarios={SCENARIOS}
                  scenarioId={scenarioId}
                  onScenarioChange={setScenarioId}
                  onStart={session.start}
                  onEnd={session.end}
                  elapsedMs={state.elapsedMs}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Playback element for the remote track. Kept in the DOM, not visible. */}
      <audio ref={audioRef} autoPlay playsInline className="hidden" />
      <audio ref={testAudioRef} src={testClip.url} preload="none" playsInline className="hidden" />

      <DebugPanel
        open={debugOpen}
        onClose={() => setDebugOpen(false)}
        session={state}
        lipsync={lipsync}
        aliveness={aliveness}
        clientRef={session.clientRef}
        deviceProfile={deviceProfile}
        tier={tier}
        tierOverride={tierOverride}
        onTierOverride={setTierOverride}
        materialStyle={materialStyle}
        onMaterialStyle={setMaterialStyle}
        avatars={AVATARS}
        avatarId={avatarId}
        onAvatarId={setAvatarId}
        clips={TEST_CLIPS}
        clipId={clipId}
        onClipId={(id) => { const el = testAudioRef.current; if (el) { el.pause(); el.currentTime = 0; } lipsync.detachSource(); setTestClipPlaying(false); setClipId(id); }}
        avatarInfo={avatarInfo}
        onPlayTestClip={toggleTestClip}
        testClipPlaying={testClipPlaying}
      />
    </main>
  );
}

"use client";
import { useEffect, useRef, useState } from "react";
import type { Aliveness } from "@/lib/aliveness";
import type { DeviceProfile, QualityTier } from "@/lib/deviceTier";
import { VISEME_NAMES, type LipsyncDriver, type LipsyncMode } from "@/lib/lipsync";
import { metrics, type CostBreakdown, type FpsSnapshot, type AssetBytes, type LatencySample } from "@/lib/metrics";
import type { RealtimeClient, WebRtcByteStats } from "@/lib/realtime";
import type { SessionState } from "@/lib/useSession";
import type { AvatarLoadInfo, MaterialStyle } from "./Avatar";
import type { AvatarDef, TestClip } from "@/lib/config";

export type TierOverride = "auto" | QualityTier;

type Props = {
  open: boolean;
  onClose: () => void;
  session: SessionState;
  lipsync: LipsyncDriver;
  aliveness: Aliveness;
  clientRef: React.RefObject<RealtimeClient | null>;
  deviceProfile: DeviceProfile | null;
  tier: QualityTier;
  tierOverride: TierOverride;
  onTierOverride: (t: TierOverride) => void;
  materialStyle: MaterialStyle;
  onMaterialStyle: (m: MaterialStyle) => void;
  avatars: AvatarDef[];
  avatarId: string;
  onAvatarId: (id: string) => void;
  clips: TestClip[];
  clipId: string;
  onClipId: (id: string) => void;
  avatarInfo: AvatarLoadInfo | null;
  onPlayTestClip: () => void;
  testClipPlaying: boolean;
};

type Snapshot = {
  fps: FpsSnapshot;
  dpr: number;
  weights: Record<string, number>;
  energy: number;
  viseme: string;
  speaking: boolean;
  source: string;
  latency: LatencySample[];
  medianEvent: number | null;
  medianAudible: number | null;
  cost: CostBreakdown;
  webrtc: WebRtcByteStats | null;
  assets: AssetBytes;
  elapsedMin: number;
};

function fmtBytes(n: number | null | undefined) {
  if (n === null || n === undefined) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}
function fmtMs(n: number | null | undefined) {
  return n === null || n === undefined ? "–" : `${Math.round(n)} ms`;
}
function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function Row({ label, value, mono = true }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-ink-3">{label}</span>
      <span className={`text-right ${mono ? "font-mono tabular-nums" : ""}`}>{value}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-line/70 bg-paper p-3">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-ink-2 uppercase">{title}</h3>
      <div className="text-[12px] leading-snug">{children}</div>
    </section>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 py-0.5">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-sage" />
    </label>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block py-0.5">
      <span className="flex justify-between">
        <span>{label}</span>
        <span className="font-mono tabular-nums">{value.toFixed(2)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-0.5 w-full accent-sage"
      />
    </label>
  );
}

export function DebugPanel(props: Props) {
  const { open, onClose, session, lipsync, aliveness, clientRef, deviceProfile, tier, tierOverride, onTierOverride, materialStyle, onMaterialStyle, avatars, avatarId, onAvatarId, clips, clipId, onClipId, avatarInfo, onPlayTestClip, testClipPlaying } = props;
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [, force] = useState(0);
  const bump = () => force((n) => n + 1);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!open) return;
    const tick = () => {
      const f = lipsync.frame;
      const lat = metrics.latency;
      setSnap({
        fps: metrics.fpsSnapshot(),
        dpr: typeof window !== "undefined" ? window.devicePixelRatio : 1,
        weights: { ...f.weights },
        energy: f.energy,
        viseme: f.viseme,
        speaking: f.speaking,
        source: f.source,
        latency: lat.slice(-12),
        medianEvent: median(lat.map((l) => l.eventMs).filter((v): v is number => v !== null)),
        medianAudible: median(lat.map((l) => l.audibleMs).filter((v): v is number => v !== null)),
        cost: metrics.cost(),
        webrtc: metrics.webrtc,
        assets: metrics.assetBytes(),
        elapsedMin: metrics.elapsedMinutes(),
      });
    };
    tick();
    timer.current = setInterval(tick, 250);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [open, lipsync]);

  if (!open) return null;
  const ls = lipsync.settings;
  const as = aliveness.settings;
  const conn = session.connection;
  const audioBytes = snap?.webrtc ? snap.webrtc.audioBytesReceived + snap.webrtc.audioBytesSent : null;
  const transportBytes = snap?.webrtc ? snap.webrtc.transportBytesReceived + snap.webrtc.transportBytesSent : null;
  const perMin = (n: number | null) => (n !== null && snap && snap.elapsedMin > 0.05 ? fmtBytes(n / snap.elapsedMin) + "/min" : "–");

  return (
    <aside
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[380px] flex-col border-l border-line bg-paper-2/95 text-ink shadow-xl backdrop-blur"
      role="dialog"
      aria-label="Debug and instrumentation panel"
    >
      <header className="flex items-center justify-between border-b border-line px-3 py-2">
        <h2 className="text-sm font-semibold">Debug · instrumentation</h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => metrics.logAndDownload(true)}
            className="rounded-md border border-line bg-paper px-2 py-1 text-xs hover:bg-paper-3"
          >
            Download JSON
          </button>
          <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-paper-3" aria-label="Close debug panel">
            Close (`)
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        <Section title="Rendering">
          <Row label="FPS (now / mean / p5)" value={snap ? `${snap.fps.current.toFixed(0)} / ${snap.fps.mean.toFixed(0)} / ${snap.fps.p5.toFixed(0)}` : "–"} />
          <Row label="FPS histogram" value={snap ? Object.entries(snap.fps.histogram).map(([k, v]) => `${k}:${v}`).join(" ") : "–"} />
          <Row label="devicePixelRatio" value={snap ? `${snap.dpr.toFixed(2)} (cap ${tier === "high" ? 2 : 1})` : "–"} />
          <Row label="Tier" value={`${tier}${tierOverride !== "auto" ? " (override)" : " (auto)"}`} />
          <Row label="GPU" value={<span className="max-w-[220px] truncate" title={deviceProfile?.renderer ?? ""}>{deviceProfile?.renderer ?? "–"}</span>} mono={false} />
          <Row label="Cores / memory" value={`${deviceProfile?.hardwareConcurrency ?? "?"} / ${deviceProfile?.deviceMemoryGb ?? "?"} GB`} />
          <Row label="Tier reasons" value={<span className="max-w-[220px] text-right">{deviceProfile?.reasons.join("; ") ?? "–"}</span>} mono={false} />
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span>Quality tier override</span>
            <select value={tierOverride} onChange={(e) => onTierOverride(e.target.value as TierOverride)} className="rounded border border-line bg-paper px-1.5 py-0.5 text-xs">
              <option value="auto">auto</option>
              <option value="high">high</option>
              <option value="low">low</option>
            </select>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span>Skin material</span>
            <select value={materialStyle} onChange={(e) => onMaterialStyle(e.target.value as MaterialStyle)} className="rounded border border-line bg-paper px-1.5 py-0.5 text-xs">
              <option value="stylised">stylised (matte)</option>
              <option value="textured">textured (scan)</option>
            </select>
          </div>
        </Section>

        <Section title="Connection">
          <Row label="Session" value={session.phase} />
          <Row label="Peer / ICE" value={conn ? `${conn.connectionState} / ${conn.iceConnectionState}` : "–"} />
          <Row label="ICE gathering / data ch." value={conn ? `${conn.iceGatheringState} / ${conn.dataChannelState}` : "–"} />
          <Row label="Model" value={conn?.model ?? "–"} />
          <Row label="Call id" value={<span className="max-w-[200px] truncate">{conn?.callId ?? "–"}</span>} />
          <Row label="RTT / jitter / loss" value={snap?.webrtc ? `${fmtMs(snap.webrtc.rttMs)} / ${snap.webrtc.jitterMs.toFixed(0)} ms / ${snap.webrtc.audioPacketsLost}` : "–"} />
          <button
            type="button"
            onClick={() => clientRef.current?.interrupt()}
            disabled={session.phase !== "live"}
            className="mt-1.5 rounded-md border border-line bg-paper px-2 py-1 text-xs hover:bg-paper-3 disabled:opacity-40"
          >
            Interrupt character now
          </button>
        </Section>

        <Section title="Lip sync">
          <Toggle label="Lip sync enabled" checked={ls.enabled} onChange={(v) => { ls.enabled = v; bump(); }} />
          <div className="my-1 flex items-center justify-between gap-2">
            <span>Shape source</span>
            <select
              value={ls.mode}
              onChange={(e) => { ls.mode = e.target.value as LipsyncMode; bump(); }}
              className="rounded border border-line bg-paper px-1.5 py-0.5 text-xs"
            >
              <option value="blend">vowel-space blend</option>
              <option value="text">transcript + audio timing</option>
              <option value="classifier">wawa classifier</option>
            </select>
          </div>
          <p className="mb-1 text-[11px] text-ink-3">
            {ls.mode === "blend"
              ? "Blends mouth shapes from F1/F2 energy. Continuous and co-articulated."
              : ls.mode === "text"
                ? "Shape identity from the streamed transcript, timing from energy onsets. Live sessions only — a local clip has no transcript."
                : "wawa-lipsync's 15-way winner-take-all. Returns viseme_E for ~75% of speaking frames."}
          </p>
          <Slider label="Smoothing (attack, per frame @60)" value={ls.smoothing} min={0.05} max={0.9} step={0.01} onChange={(v) => { ls.smoothing = v; bump(); }} />
          <Slider label="Release (decay to rest)" value={ls.release} min={0.05} max={0.9} step={0.01} onChange={(v) => { ls.release = v; bump(); }} />
          <Slider label="Gain" value={ls.gain} min={0.2} max={2.5} step={0.05} onChange={(v) => { ls.gain = v; bump(); }} />
          <Slider label="Silence threshold" value={ls.threshold} min={0} max={0.15} step={0.005} onChange={(v) => { ls.threshold = v; bump(); }} />
          {ls.mode === "text" && (
            <Slider label="Text weight (vs acoustic)" value={ls.textWeight} min={0} max={1} step={0.05} onChange={(v) => { ls.textWeight = v; bump(); }} />
          )}
          <Slider label="Jaw from energy" value={ls.jawFromEnergy} min={0} max={0.8} step={0.01} onChange={(v) => { ls.jawFromEnergy = v; bump(); }} />
          <Row label="Source / viseme / energy" value={snap ? `${snap.source} / ${snap.viseme} / ${snap.energy.toFixed(2)}` : "–"} />
          <div className="mt-1.5 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-0.5">
            {VISEME_NAMES.filter((n) => n !== "sil").map((n) => {
              const w = snap?.weights[n] ?? 0;
              return (
                <div key={n} className="contents">
                  <span className="font-mono text-[11px] text-ink-3">{n}</span>
                  <div className="h-2 rounded bg-paper-3">
                    <div className="h-2 rounded bg-sage transition-[width] duration-75" style={{ width: `${Math.round(w * 100)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span>Test clip</span>
            <select value={clipId} onChange={(e) => onClipId(e.target.value)} className="max-w-[210px] rounded border border-line bg-paper px-1.5 py-0.5 text-xs">
              {clips.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </div>
          <p className="mb-1 text-[11px] text-ink-3">{clips.find((c) => c.id === clipId)?.note}</p>
          <button
            type="button"
            onClick={onPlayTestClip}
            disabled={session.phase === "live" || session.phase === "connecting"}
            className="mt-2 rounded-md border border-line bg-paper px-2 py-1 text-xs hover:bg-paper-3 disabled:opacity-40"
          >
            {testClipPlaying ? "Stop test clip" : "Play local test clip through the pipeline (no API)"}
          </button>
        </Section>

        <Section title="Aliveness">
          <Toggle label="Aliveness layer enabled" checked={as.enabled} onChange={(v) => { as.enabled = v; bump(); }} />
          <div className="grid grid-cols-2 gap-x-3">
            <Toggle label="Blink" checked={as.blink} onChange={(v) => { as.blink = v; bump(); }} />
            <Toggle label="Saccades" checked={as.saccades} onChange={(v) => { as.saccades = v; bump(); }} />
            <Toggle label="Breathing" checked={as.breathing} onChange={(v) => { as.breathing = v; bump(); }} />
            <Toggle label="Head sway" checked={as.headSway} onChange={(v) => { as.headSway = v; bump(); }} />
            <Toggle label="Listening posture" checked={as.listening} onChange={(v) => { as.listening = v; bump(); }} />
            <Toggle label="Reduced motion" checked={as.reducedMotion} onChange={(v) => { as.reducedMotion = v; bump(); }} />
          </div>
          <Slider label="Intensity" value={as.intensity} min={0} max={1.5} step={0.05} onChange={(v) => { as.intensity = v; bump(); }} />
          <Row label="Listening / speaking" value={`${session.userSpeaking ? "yes" : "no"} / ${session.assistantSpeaking ? "yes" : "no"}`} />
        </Section>

        <Section title="Latency (user stopped → character audio)">
          <Row label="Median event / audible" value={snap ? `${fmtMs(snap.medianEvent)} / ${fmtMs(snap.medianAudible)}` : "–"} />
          <p className="mt-1 text-[11px] text-ink-3">event = output_audio_buffer.started received; audible = first energy on the remote track.</p>
          <ol className="mt-1 max-h-28 overflow-y-auto font-mono text-[11px]">
            {snap?.latency.length ? (
              [...snap.latency].reverse().map((l) => (
                <li key={l.index} className="flex justify-between">
                  <span className="text-ink-3">#{l.index}</span>
                  <span>{fmtMs(l.eventMs)} / {fmtMs(l.audibleMs)}</span>
                </li>
              ))
            ) : (
              <li className="text-ink-3">no turns yet</li>
            )}
          </ol>
        </Section>

        <Section title="Bytes">
          <Row label="GLB" value={snap?.assets.glb ? `${fmtBytes(snap.assets.glb.transferBytes)}${snap.assets.glb.fromCache ? " (cache)" : ""} · ${fmtMs(snap.assets.glb.durationMs)}` : "–"} />
          <Row label="GLB decode" value={fmtMs(avatarInfo?.decodeMs)} />
          <Row label="JS + CSS" value={fmtBytes(snap?.assets.scriptsAndCssBytes)} />
          <Row label="Page total (assets)" value={fmtBytes(snap?.assets.totalBytes)} />
          <Row label="Audio RTP in / out" value={snap?.webrtc ? `${fmtBytes(snap.webrtc.audioBytesReceived)} / ${fmtBytes(snap.webrtc.audioBytesSent)}` : "–"} />
          <Row label="Data channel in / out" value={snap?.webrtc ? `${fmtBytes(snap.webrtc.dataChannelBytesReceived)} / ${fmtBytes(snap.webrtc.dataChannelBytesSent)}` : "–"} />
          <Row label="Transport total" value={fmtBytes(transportBytes)} />
          <Row label="Audio / transport per minute" value={`${perMin(audioBytes)} · ${perMin(transportBytes)}`} />
          <Row label="Cold load → first frame" value={fmtMs(metrics.firstFrameAt)} />
          <Row label="Connect time" value={metrics.connectedAt && metrics.sessionStartedAt ? fmtMs(metrics.connectedAt - metrics.sessionStartedAt) : "–"} />
        </Section>

        <Section title="Estimated cost (usage-based)">
          <Row label="Realtime (mini)" value={snap ? `$${snap.cost.realtimeUsd.toFixed(4)}` : "–"} />
          <Row label="…at full-tier prices" value={snap ? `$${snap.cost.realtimeFullTierUsd.toFixed(4)}` : "–"} />
          <Row label="Input transcription" value={snap ? `$${snap.cost.transcriptionUsd.toFixed(4)}` : "–"} />
          <Row label="Evaluation" value={snap ? `$${snap.cost.evaluationUsd.toFixed(4)}` : "–"} />
          <Row label="Total / per minute" value={snap ? `$${snap.cost.totalUsd.toFixed(4)} / ${snap.cost.perMinuteUsd === null ? "–" : "$" + snap.cost.perMinuteUsd.toFixed(4)}` : "–"} />
          <Row label="Tokens in (text/audio, cached)" value={`${metrics.usage.textInput}/${metrics.usage.audioInput} (${metrics.usage.textInputCached}/${metrics.usage.audioInputCached})`} />
          <Row label="Tokens out (text/audio)" value={`${metrics.usage.textOutput}/${metrics.usage.audioOutput}`} />
          <div className="mt-1.5 grid grid-cols-2 gap-x-2">
            <Slider label="$/M audio in" value={metrics.pricing.audioInput} min={0} max={100} step={0.5} onChange={(v) => { metrics.pricing.audioInput = v; bump(); }} />
            <Slider label="$/M audio out" value={metrics.pricing.audioOutput} min={0} max={200} step={0.5} onChange={(v) => { metrics.pricing.audioOutput = v; bump(); }} />
          </div>
          <details className="mt-1">
            <summary className="cursor-pointer text-[11px] text-ink-2">Assumptions</summary>
            <ul className="mt-1 list-disc space-y-1 pl-4 text-[11px] text-ink-2">
              {snap?.cost.assumptions.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </details>
        </Section>

        <Section title="Avatar asset">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span>Model</span>
            <select value={avatarId} onChange={(e) => onAvatarId(e.target.value)} className="max-w-[200px] rounded border border-line bg-paper px-1.5 py-0.5 text-xs">
              {avatars.map((a) => (
                <option key={a.id} value={a.id}>{a.label}</option>
              ))}
            </select>
          </div>
          <p className="mb-1.5 text-[11px] text-ink-3">{avatars.find((a) => a.id === avatarId)?.note}</p>
          <Row label="Morph convention" value={avatarInfo?.morphConvention ?? "–"} />
          <Row label="Morph targets / ARKit / visemes" value={avatarInfo ? `${avatarInfo.morphTargetCount} / ${avatarInfo.arkitFound} / ${avatarInfo.oculusVisemes}` : "–"} />
          <Row label="Meshes driven" value={avatarInfo?.morphMeshCount ?? "–"} />
          <Row label="Triangles" value={avatarInfo?.triangles.toLocaleString() ?? "–"} />
          {avatarInfo && avatarInfo.oculusVisemes >= 15 ? (
            <p className="mt-1 text-[11px] text-sage-2">15 authored visemes — driven directly, no ARKit recipe needed.</p>
          ) : avatarInfo ? (
            <p className="mt-1 text-[11px] text-ink-3">No viseme set — mouth shapes are synthesised from ARKit recipes.</p>
          ) : null}
        </Section>

        <Section title="Event log (latest)">
          <ol className="max-h-36 overflow-y-auto font-mono text-[11px]">
            {[...session.eventLog].reverse().slice(0, 40).map((e, i) => (
              <li key={i} className="flex gap-2">
                <span className="w-14 shrink-0 text-right text-ink-3">{(e.at / 1000).toFixed(1)}s</span>
                <span className={e.dir === "out" ? "text-clay" : "text-ink-2"}>{e.dir === "out" ? "→" : "←"}</span>
                <span className="truncate">{e.type}</span>
              </li>
            ))}
          </ol>
        </Section>
      </div>
    </aside>
  );
}

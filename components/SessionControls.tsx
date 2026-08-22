"use client";
import { useState } from "react";
import type { Scenario } from "@/lib/scenarios";
import type { SessionPhase } from "@/lib/useSession";
import { SESSION_CAP_MS } from "@/lib/config";

type MicState = "unknown" | "checking" | "ok" | "denied" | "unavailable";

type Props = {
  phase: SessionPhase;
  scenarios: Scenario[];
  scenarioId: string;
  onScenarioChange: (id: string) => void;
  onStart: () => void;
  onEnd: () => void;
  elapsedMs: number;
};

function formatTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function SessionControls({ phase, scenarios, scenarioId, onScenarioChange, onStart, onEnd, elapsedMs }: Props) {
  const [mic, setMic] = useState<{ state: MicState; label?: string }>({ state: "unknown" });

  const checkMic = async () => {
    setMic({ state: "checking" });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const label = stream.getAudioTracks()[0]?.label || "Microphone";
      stream.getTracks().forEach((t) => t.stop());
      setMic({ state: "ok", label });
    } catch (err) {
      const name = (err as DOMException | undefined)?.name;
      setMic({ state: name === "NotAllowedError" || name === "SecurityError" ? "denied" : "unavailable" });
    }
  };

  const remaining = SESSION_CAP_MS - elapsedMs;
  const nearCap = phase === "live" && remaining < 30_000;

  if (phase === "idle" || phase === "ended" || phase === "error") {
    return (
      <div className="flex flex-col gap-5">
        <fieldset>
          <legend className="mb-2 text-sm font-medium tracking-wide text-ink-2 uppercase">Scenario</legend>
          <div className="grid gap-2">
            {scenarios.map((s) => {
              const selected = s.id === scenarioId;
              return (
                <label
                  key={s.id}
                  className={`cursor-pointer rounded-xl border px-4 py-3 transition-colors ${
                    selected ? "border-sage bg-sage-soft" : "border-line bg-paper hover:bg-paper-2"
                  }`}
                >
                  <input
                    type="radio"
                    name="scenario"
                    value={s.id}
                    checked={selected}
                    onChange={() => onScenarioChange(s.id)}
                    className="sr-only"
                  />
                  <span className="block text-[15px] font-medium">{s.displayName}</span>
                  <span className="mt-0.5 block text-sm text-ink-2">{s.description}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={checkMic}
            className="rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink-2 hover:bg-paper-2"
          >
            {mic.state === "checking" ? "Checking microphone…" : "Check microphone"}
          </button>
          <span className="text-sm" role="status">
            {mic.state === "ok" && <span className="text-sage-2">Microphone ready · {mic.label}</span>}
            {mic.state === "denied" && (
              <span className="text-clay">Microphone blocked. Allow it in the address bar, then check again.</span>
            )}
            {mic.state === "unavailable" && <span className="text-clay">No microphone found.</span>}
          </span>
        </div>

        <button
          type="button"
          onClick={onStart}
          className="w-full rounded-xl bg-sage px-5 py-3.5 text-[15px] font-medium text-white shadow-sm transition-colors hover:bg-sage-2 sm:w-auto"
        >
          Start session
        </button>
        <p className="text-xs text-ink-3">
          Sessions are capped at {Math.round(SESSION_CAP_MS / 60000)} minutes. You can interrupt the character at any time by
          speaking.
        </p>
      </div>
    );
  }

  // connecting / live / ending
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex items-center gap-3">
        <span
          className={`inline-block h-2.5 w-2.5 rounded-full ${
            phase === "live" ? "bg-sage" : "bg-sun pulse-soft"
          }`}
          aria-hidden
        />
        <div className="leading-tight">
          <div className="text-sm font-medium">
            {phase === "connecting" ? "Connecting…" : phase === "ending" ? "Ending…" : "Live"}
          </div>
          {phase === "live" && (
            <div className={`font-mono text-sm tabular-nums ${nearCap ? "text-clay" : "text-ink-2"}`} aria-live="polite">
              {formatTime(elapsedMs)} <span className="text-ink-3">/ {formatTime(SESSION_CAP_MS)}</span>
            </div>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={onEnd}
        className="rounded-xl border border-clay/40 bg-paper px-4 py-2.5 text-sm font-medium text-clay hover:bg-clay-soft"
      >
        {phase === "connecting" ? "Cancel" : "End session"}
      </button>
    </div>
  );
}

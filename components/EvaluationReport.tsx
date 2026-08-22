"use client";
import { useState } from "react";
import type { EvaluationResponse } from "@/lib/evaluation";
import type { TranscriptEntry } from "@/lib/useSession";
import type { Scenario } from "@/lib/scenarios";
import { sessionCapLabel } from "@/lib/config";

type Props = {
  scenario: Scenario;
  transcript: TranscriptEntry[];
  result: EvaluationResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onDownloadSummary: () => void;
  onNewSession: () => void;
  endReason: "user" | "cap" | "failure" | null;
};

function ScoreDots({ score }: { score: number }) {
  return (
    <span className="inline-flex items-center gap-1" aria-label={`${score} out of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`inline-block h-2.5 w-2.5 rounded-full ${i <= score ? "bg-sage" : "bg-paper-3"}`} />
      ))}
      <span className="ml-1.5 font-mono text-sm tabular-nums text-ink-2">{score}/5</span>
    </span>
  );
}

export function EvaluationReport({
  scenario,
  transcript,
  result,
  loading,
  error,
  onRetry,
  onDownloadSummary,
  onNewSession,
  endReason,
}: Props) {
  const [copied, setCopied] = useState(false);

  const copyTranscript = async () => {
    const text = transcript
      .map((e) => `${e.role === "user" ? "You" : scenario.displayName}: ${e.text}${e.interrupted ? " (interrupted)" : ""}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="flex flex-col gap-5" aria-label="Session evaluation">
      <header>
        <h2 className="text-lg font-semibold">Session ended</h2>
        <p className="text-sm text-ink-2">
          {endReason === "cap"
            ? `The ${sessionCapLabel()} session cap was reached.`
            : endReason === "failure"
              ? "The session ended because of a connection problem."
              : "Nice work. Here is how it went."}
        </p>
      </header>

      {loading && (
        <div className="rounded-xl border border-line bg-paper-2 p-4 text-sm text-ink-2" role="status">
          <span className="pulse-soft">Scoring the conversation…</span>
        </div>
      )}

      {error && !loading && (
        <div className="rounded-xl border border-clay/30 bg-clay-soft p-4 text-sm">
          <p className="font-medium text-clay">Evaluation unavailable</p>
          <p className="mt-1 text-ink-2">{error}</p>
          <button type="button" onClick={onRetry} className="mt-3 rounded-lg bg-paper px-3 py-1.5 text-sm hover:bg-paper-2">
            Try again
          </button>
        </div>
      )}

      {result && (
        <div className="flex flex-col gap-4">
          <ul className="flex flex-col gap-3">
            {result.evaluation.criteria.map((c) => (
              <li key={c.id} className="rounded-xl border border-line bg-paper p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{c.name}</h3>
                  <ScoreDots score={c.score} />
                </div>
                <p className="mt-1.5 text-sm text-ink-2">{c.justification}</p>
                {c.evidenceQuote && (
                  <blockquote className="mt-2 border-l-2 border-sage/50 pl-3 text-sm text-ink italic">
                    “{c.evidenceQuote}”
                  </blockquote>
                )}
              </li>
            ))}
          </ul>
          <div className="rounded-xl bg-paper-2 p-4">
            <h3 className="text-sm font-medium tracking-wide text-ink-2 uppercase">Overall</h3>
            <p className="mt-1.5 text-[15px] leading-relaxed">{result.evaluation.overallFeedback}</p>
            <h3 className="mt-4 text-sm font-medium tracking-wide text-ink-2 uppercase">One thing to do differently</h3>
            <p className="mt-1.5 text-[15px] leading-relaxed">{result.evaluation.oneThingToChange}</p>
          </div>
          <p className="text-xs text-ink-3">
            Scored by {result.model} in {(result.durationMs / 1000).toFixed(1)}s
            {result.attempts > 1 ? ` (after ${result.attempts} attempts)` : ""}.
          </p>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copyTranscript} className="rounded-lg border border-line bg-paper px-3 py-2 text-sm hover:bg-paper-2">
          {copied ? "Copied" : "Copy transcript"}
        </button>
        <button type="button" onClick={onDownloadSummary} className="rounded-lg border border-line bg-paper px-3 py-2 text-sm hover:bg-paper-2">
          Download session JSON
        </button>
        <button type="button" onClick={onNewSession} className="rounded-lg bg-sage px-4 py-2 text-sm font-medium text-white hover:bg-sage-2">
          New session
        </button>
      </div>
    </section>
  );
}

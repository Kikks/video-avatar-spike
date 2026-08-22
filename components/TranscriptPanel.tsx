"use client";
import { useEffect, useRef } from "react";
import type { TranscriptEntry } from "@/lib/useSession";

type Props = {
  entries: TranscriptEntry[];
  characterName: string;
  userSpeaking: boolean;
  assistantSpeaking: boolean;
  live: boolean;
  className?: string;
};

export function TranscriptPanel({ entries, characterName, userSpeaking, assistantSpeaking, live, className }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [entries, userSpeaking, assistantSpeaking]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  return (
    <section className={`flex min-h-0 flex-col ${className ?? ""}`} aria-label="Live transcript">
      <header className="flex items-center justify-between px-4 pt-4 pb-2">
        <h2 className="text-sm font-medium tracking-wide text-ink-2 uppercase">Transcript</h2>
        {live && (
          <span className="text-xs text-ink-3" aria-live="polite">
            {userSpeaking ? "You're speaking" : assistantSpeaking ? `${characterName} is speaking` : "Listening"}
          </span>
        )}
      </header>
      <div
        ref={scroller}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 pb-4"
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
      >
        {entries.length === 0 ? (
          <p className="mt-6 text-sm text-ink-3">
            {live ? "Say hello when you're ready. The conversation appears here as it happens." : "Nothing yet."}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {entries.map((e) => (
              <li key={e.id} className={`flex ${e.role === "user" ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[15px] leading-relaxed ${
                    e.role === "user" ? "bg-sage-soft text-ink" : "bg-paper-2 text-ink"
                  }`}
                >
                  <div className="mb-0.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase">
                    {e.role === "user" ? "You" : characterName}
                    {e.interrupted && <span className="ml-2 normal-case tracking-normal text-ink-3">(interrupted)</span>}
                  </div>
                  <p className={e.final ? "" : "text-ink-2"}>
                    {e.text || <span className="text-ink-3">…</span>}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

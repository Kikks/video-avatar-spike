import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getScenario, type Scenario } from "@/lib/scenarios";
import {
  CLIENT_SECRET_TTL_SECONDS,
  DEFAULT_REALTIME_MODEL,
  INPUT_TRANSCRIPTION_MODEL,
  SERVER_HANGUP_GRACE_MS,
  SESSION_CAP_MS,
  SESSION_RATE_LIMIT,
} from "@/lib/config";

/**
 * POST   mint a short-lived ephemeral client secret for one scenario.
 *        The OpenAI API key is used here and only here (plus hangup below) and
 *        never leaves the server.
 * PUT    register a WebRTC call id so the server can force-hang-up at the cap.
 * DELETE hang up a call immediately (best effort, called when the user ends).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OPENAI_BASE = "https://api.openai.com/v1";

const PostBody = z.object({ scenarioId: z.string().min(1).max(64) });
const CallBody = z.object({ callId: z.string().min(1).max(256) });

// ---------------------------------------------------------------------------
// Trivial in-memory rate limit: N sessions per IP per window.
// Per-process only (restarts reset it; serverless instances each have their
// own). Good enough to stop an exposed dev deployment burning budget.
// ---------------------------------------------------------------------------
const hits = new Map<string, number[]>();

function checkRateLimit(ip: string): { limited: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - SESSION_RATE_LIMIT.windowMs;
  const recent = (hits.get(ip) ?? []).filter((t) => t > windowStart);
  if (recent.length >= SESSION_RATE_LIMIT.max) {
    const retryAfterSec = Math.ceil((recent[0] + SESSION_RATE_LIMIT.windowMs - now) / 1000);
    hits.set(ip, recent);
    return { limited: true, retryAfterSec };
  }
  recent.push(now);
  hits.set(ip, recent);
  return { limited: false, retryAfterSec: 0 };
}

function clientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "local"
  );
}

// ---------------------------------------------------------------------------
// Server-side session cap: remember live calls and hang them up at the cap.
// ---------------------------------------------------------------------------
const liveCalls = new Map<string, ReturnType<typeof setTimeout>>();

async function hangup(callId: string, apiKey: string, why: string): Promise<number> {
  try {
    const res = await fetch(`${OPENAI_BASE}/realtime/calls/${encodeURIComponent(callId)}/hangup`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    // 404 = the call already ended (e.g. the browser closed the peer connection first).
    console.log(`[session] hangup ${callId} (${why}) -> ${res.status}${res.status === 404 ? " (already ended)" : ""}`);
    return res.status;
  } catch (err) {
    console.warn(`[session] hangup ${callId} (${why}) failed`, err);
    return 0;
  }
}

function buildSessionConfig(scenario: Scenario, model: string) {
  // Shape verified against the live client_secrets reference (2026-08-22).
  return {
    type: "realtime" as const,
    model,
    instructions: scenario.characterPersona,
    output_modalities: ["audio"],
    // Bounds the cost of any single turn (~1 minute of speech at ~20 audio tokens/s).
    max_output_tokens: 1200,
    audio: {
      input: {
        transcription: { model: INPUT_TRANSCRIPTION_MODEL, language: "en" },
        noise_reduction: { type: "near_field" },
        turn_detection: {
          type: "server_vad",
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: 500,
          create_response: true,
          // The server cancels the in-flight response when the learner starts talking.
          interrupt_response: true,
        },
      },
      output: { voice: scenario.voice },
    },
  };
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "Server is missing OPENAI_API_KEY. Add it to .env.local and restart the dev server." },
      { status: 500 }
    );
  }

  const { limited, retryAfterSec } = checkRateLimit(clientIp(req));
  if (limited) {
    return NextResponse.json(
      { error: `Rate limit: at most ${SESSION_RATE_LIMIT.max} sessions per hour from one address.` },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  const parsed = PostBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const scenario = getScenario(parsed.data.scenarioId);
  if (!scenario) {
    return NextResponse.json({ error: "Unknown scenario." }, { status: 404 });
  }

  const model = process.env.REALTIME_MODEL || DEFAULT_REALTIME_MODEL;
  const session = buildSessionConfig(scenario, model);

  const upstream = await fetch(`${OPENAI_BASE}/realtime/client_secrets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      expires_after: { anchor: "created_at", seconds: CLIENT_SECRET_TTL_SECONDS },
      session,
    }),
  }).catch((err: unknown) => {
    console.error("[session] client_secrets fetch failed", err);
    return null;
  });

  if (!upstream) {
    return NextResponse.json({ error: "Could not reach OpenAI." }, { status: 502 });
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "");
    console.error(`[session] client_secrets ${upstream.status}: ${text.slice(0, 500)}`);
    let detail: string | undefined;
    try {
      detail = JSON.parse(text)?.error?.message;
    } catch {
      detail = text.slice(0, 200) || undefined;
    }
    return NextResponse.json(
      { error: `OpenAI refused to create a session (${upstream.status}).`, detail },
      { status: 502 }
    );
  }

  const data = (await upstream.json()) as { value?: string; expires_at?: number };
  if (!data.value) {
    return NextResponse.json({ error: "OpenAI returned no client secret." }, { status: 502 });
  }

  // Only the short-lived secret crosses to the browser. Never the API key.
  return NextResponse.json({
    clientSecret: data.value,
    expiresAt: data.expires_at ?? null,
    model,
    sessionConfig: session,
    sessionCapMs: SESSION_CAP_MS,
  });
}

export async function PUT(req: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Missing OPENAI_API_KEY." }, { status: 500 });
  const parsed = CallBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body." }, { status: 400 });
  const { callId } = parsed.data;
  const existing = liveCalls.get(callId);
  if (existing) clearTimeout(existing);
  const delay = SESSION_CAP_MS + SERVER_HANGUP_GRACE_MS;
  const timer = setTimeout(() => {
    liveCalls.delete(callId);
    void hangup(callId, apiKey, "server-side cap reached");
  }, delay);
  liveCalls.set(callId, timer);
  return NextResponse.json({ ok: true, hangupInMs: delay });
}

export async function DELETE(req: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Missing OPENAI_API_KEY." }, { status: 500 });
  const parsed = CallBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body." }, { status: 400 });
  const { callId } = parsed.data;
  const timer = liveCalls.get(callId);
  if (timer) clearTimeout(timer);
  liveCalls.delete(callId);
  const status = await hangup(callId, apiKey, "client ended session");
  return NextResponse.json({ ok: true, upstreamStatus: status });
}

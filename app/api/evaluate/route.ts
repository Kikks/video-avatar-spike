import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_EVAL_MODEL } from "@/lib/config";
import { EvaluateRequestSchema, EvaluationResultSchema, type EvaluationResponse, type TranscriptLine } from "@/lib/evaluation";
import { getScenario, type Scenario } from "@/lib/scenarios";

/**
 * Scores a finished transcript against the scenario's criteria with a cheap text
 * model (not the realtime model). Asks for strict JSON, validates with zod,
 * retries once on malformed output, then fails gracefully.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";

function buildJsonSchema(scenario: Scenario) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      criteria: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string", enum: scenario.evaluationCriteria.map((c) => c.id) },
            name: { type: "string" },
            score: { type: "integer", minimum: 1, maximum: 5 },
            justification: { type: "string", description: "One sentence." },
            evidenceQuote: {
              type: "string",
              description: "A short verbatim quote from the LEARNER's lines in the transcript. Empty string if the learner said nothing relevant.",
            },
          },
          required: ["id", "name", "score", "justification", "evidenceQuote"],
        },
      },
      overallFeedback: { type: "string", description: "One paragraph, addressed to the learner." },
      oneThingToChange: { type: "string", description: "One concrete, specific thing to do differently next time." },
    },
    required: ["criteria", "overallFeedback", "oneThingToChange"],
  } as const;
}

function renderTranscript(lines: TranscriptLine[]): string {
  if (!lines.length) return "(The learner did not say anything.)";
  return lines
    .map((l) => {
      const who = l.role === "user" ? "LEARNER" : "CHARACTER";
      const suffix = l.interrupted ? " [the learner interrupted here]" : "";
      return `${who}: ${l.text.trim() || "(inaudible)"}${suffix}`;
    })
    .join("\n");
}

function buildMessages(scenario: Scenario, lines: TranscriptLine[]) {
  const criteria = scenario.evaluationCriteria
    .map((c, i) => `${i + 1}. id="${c.id}" name="${c.name}": what good looks like: ${c.description}`)
    .join("\n");
  const system = `You are a strict but fair coach scoring a practice call. The LEARNER is the person practising; the CHARACTER is an AI roleplay partner (do not score the character). Score ONLY the learner's behaviour against the criteria, using ONLY evidence in the transcript. Be concrete and specific; quote the learner verbatim as evidence (short quotes). Scores are integers 1-5: 1 = absent or harmful, 3 = adequate, 5 = excellent. If the learner said very little, score low and say so plainly. Return exactly one entry per criterion, in the given order, using the given ids and names.`;
  const user = `SCENARIO: ${scenario.displayName} — ${scenario.description}

CRITERIA:
${criteria}

TRANSCRIPT:
${renderTranscript(lines)}

Return the evaluation as JSON.`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

async function callModel(apiKey: string, model: string, scenario: Scenario, lines: TranscriptLine[], attempt: number) {
  const body: Record<string, unknown> = {
    model,
    messages: buildMessages(scenario, lines),
    response_format: {
      type: "json_schema",
      json_schema: { name: "call_evaluation", strict: true, schema: buildJsonSchema(scenario) },
    },
  };
  // gpt-5 family: keep reasoning minimal; this is a rubric, not a puzzle.
  if (/^gpt-5/.test(model)) body.reasoning_effort = "minimal";
  else body.temperature = 0.2;
  if (attempt > 1) {
    (body.messages as { role: string; content: string }[]).push({
      role: "user",
      content: "Your previous answer was not valid JSON for the schema. Return ONLY valid JSON matching the schema.",
    });
  }
  const res = await fetch(OPENAI_CHAT_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text.slice(0, 300);
    try {
      message = JSON.parse(text)?.error?.message ?? message;
    } catch {}
    throw new Error(`OpenAI ${res.status}: ${message}`);
  }
  const data = JSON.parse(text) as {
    choices?: { message?: { content?: string; refusal?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  const refusal = data.choices?.[0]?.message?.refusal;
  if (refusal) throw new Error(`Model refused: ${refusal}`);
  const usage = {
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { ok: false as const, usage, reason: "not JSON" };
  }
  const validated = EvaluationResultSchema.safeParse(parsed);
  if (!validated.success) return { ok: false as const, usage, reason: validated.error.message.slice(0, 300) };
  return { ok: true as const, usage, evaluation: validated.data };
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "Server is missing OPENAI_API_KEY." }, { status: 500 });
  }
  const parsed = EvaluateRequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  const scenario = getScenario(parsed.data.scenarioId);
  if (!scenario) return NextResponse.json({ error: "Unknown scenario." }, { status: 404 });

  const model = process.env.EVAL_MODEL || DEFAULT_EVAL_MODEL;
  const started = Date.now();
  const usageTotal = { inputTokens: 0, outputTokens: 0 };
  let lastReason = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await callModel(apiKey, model, scenario, parsed.data.transcript, attempt);
      usageTotal.inputTokens += result.usage.inputTokens;
      usageTotal.outputTokens += result.usage.outputTokens;
      if (result.ok) {
        // Make sure every criterion is present and in order; fill gaps defensively.
        const byId = new Map(result.evaluation.criteria.map((c) => [c.id, c]));
        const criteria = scenario.evaluationCriteria.map(
          (c) =>
            byId.get(c.id) ?? {
              id: c.id,
              name: c.name,
              score: 1,
              justification: "The evaluator did not return a score for this criterion.",
              evidenceQuote: "",
            }
        );
        const response: EvaluationResponse = {
          evaluation: { ...result.evaluation, criteria },
          model,
          usage: usageTotal,
          attempts: attempt,
          durationMs: Date.now() - started,
        };
        return NextResponse.json(response);
      }
      lastReason = result.reason;
      console.warn(`[evaluate] attempt ${attempt} invalid output: ${result.reason}`);
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
      console.error(`[evaluate] attempt ${attempt} failed: ${lastReason}`);
      // A retry only helps malformed output. Auth, quota and model-access failures
      // (404 "organization must be verified") are permanent: bail rather than pay twice.
      if (/\b(401|403|404|429)\b|insufficient_quota/.test(lastReason)) break;
    }
  }
  return NextResponse.json(
    { error: "The evaluation could not be produced.", detail: lastReason, usage: usageTotal },
    { status: 502 }
  );
}

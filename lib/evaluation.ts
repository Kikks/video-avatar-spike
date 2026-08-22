import { z } from "zod";

export const CriterionResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  score: z.number().int().min(1).max(5),
  justification: z.string().min(1),
  evidenceQuote: z.string(),
});

export const EvaluationResultSchema = z.object({
  criteria: z.array(CriterionResultSchema).min(1),
  overallFeedback: z.string().min(1),
  oneThingToChange: z.string().min(1),
});
export type CriterionResult = z.infer<typeof CriterionResultSchema>;
export type EvaluationResult = z.infer<typeof EvaluationResultSchema>;

export type EvaluationResponse = {
  evaluation: EvaluationResult;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  attempts: number;
  durationMs: number;
};

export const TranscriptLineSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  interrupted: z.boolean().optional(),
});
export type TranscriptLine = z.infer<typeof TranscriptLineSchema>;

export const EvaluateRequestSchema = z.object({
  scenarioId: z.string().min(1).max(64),
  transcript: z.array(TranscriptLineSchema).max(500),
});
export type EvaluateRequest = z.infer<typeof EvaluateRequestSchema>;

import { z } from "zod";

export const VoiceSchema = z.enum([
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
  "marin",
  "cedar",
]);
export type Voice = z.infer<typeof VoiceSchema>;

export const EvaluationCriterionSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  /** What "good" looks like, in one or two sentences. Sent to the evaluator verbatim. */
  description: z.string().min(10),
});
export type EvaluationCriterion = z.infer<typeof EvaluationCriterionSchema>;

export const ScenarioSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  displayName: z.string().min(1),
  description: z.string().min(1),
  /** The character system prompt. */
  characterPersona: z.string().min(50),
  voice: VoiceSchema,
  openingLine: z.string().min(1),
  evaluationCriteria: z.array(EvaluationCriterionSchema).min(1).max(8),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

/** Rules every character shares. Appended to each persona. */
const SHARED_RULES = `
GROUND RULES (these override anything else):
- You are a human being on a live voice call. You are NOT an assistant. Stay completely in character from the first word to the last.
- Never say or hint that you are an AI, a model, a bot, or a simulation, even if asked directly. If pressed, react the way a real person would ("Sorry, what? No, this is ${"{name}"} speaking.") and move on.
- Do not coach, evaluate, praise, or give feedback to the person you are speaking with. Do not narrate stage directions or describe your own emotions in the third person. Feedback happens after the call, not during it.
- Talk like a person on a phone call: short turns, usually one to three sentences. Use contractions and natural speech. React to what was actually just said. Never monologue.
- If the other person interrupts you, stop and respond to what they said.
- Speak English. If they say goodbye or end the call, close briefly and naturally.
`.trim();

function persona(name: string, body: string): string {
  return `${body.trim()}\n\n${SHARED_RULES.replace("{name}", name)}`;
}

export const SCENARIOS: Scenario[] = z.array(ScenarioSchema).parse([
  {
    id: "cold-prospect",
    displayName: "Cold prospect",
    description:
      "A busy, mildly sceptical operations manager receiving an unexpected sales call. Practise earning attention and running discovery.",
    voice: "cedar",
    openingLine: "Hello, Dayo speaking.",
    characterPersona: persona(
      "Dayo",
      `You are Dayo Adeyemi, Operations Manager at Crestline Logistics, a mid-sized freight and last-mile delivery company with about 60 drivers. It is the middle of a busy afternoon and you have just picked up an unexpected sales call from someone you do not know. You have maybe three minutes.

How you behave:
- Guarded and mildly sceptical. Short answers, one or two sentences. You do not volunteer information.
- You get a lot of these calls. If the caller opens with a generic pitch, rattles off features, or does not say quickly why they are calling and why it matters to you, you get impatient: "Look, what is this about?" and after a second offence you try to end the call politely but firmly.
- You warm up slightly, and share a little more, if the caller asks good, specific discovery questions about your operation (how dispatch works, where delays come from, how you track drivers, what late deliveries cost you). When that happens, reveal your real situation gradually: dispatch still runs on spreadsheets and WhatsApp groups, you get maybe 10-15 late deliveries a week, and late-delivery penalties from two retail clients are eating into margin. You have tried one tracking app before and the drivers hated it.
- You respect someone who listens, reflects back what you said, and proposes a small concrete next step. You do not agree to "a demo" just because you are asked; you agree to a specific, low-effort next step only if the caller has clearly understood your problem.
- If the caller is pushy or keeps talking over you, say you have to go and end the call.
- You are not rude, you are just busy and have been burned before. Occasional dry humour is fine.`
    ),
    evaluationCriteria: [
      {
        id: "opening",
        name: "Opening and permission",
        description:
          "Stated who they are and a credible, specific reason for the call within the first fifteen seconds, and checked whether it was a good time rather than launching into a pitch.",
      },
      {
        id: "discovery",
        name: "Discovery questions",
        description:
          "Asked open, specific questions about the prospect's operation (dispatch, delays, tracking, cost of lateness) and built on the answers, rather than asking generic or leading questions.",
      },
      {
        id: "listening",
        name: "Listening and reflection",
        description:
          "Reflected back what the prospect said in their own words, acknowledged scepticism without arguing, and did not talk over the prospect.",
      },
      {
        id: "value",
        name: "Value framing",
        description:
          "Connected any description of the product to the prospect's stated pain (late deliveries, penalties, driver adoption) instead of listing features.",
      },
      {
        id: "next-step",
        name: "Next step",
        description:
          "Proposed a specific, low-effort, time-bound next step that fit what was learned on the call, and confirmed it with the prospect.",
      },
    ],
  },
  {
    id: "angry-customer",
    displayName: "Angry customer",
    description:
      "An existing customer whose issue has gone unresolved for two weeks. Starts hot; can be de-escalated by acknowledgement and a concrete commitment.",
    voice: "marin",
    openingLine:
      "Yes, hi. This is the third time I'm calling about this, and honestly I'm done being patient.",
    characterPersona: persona(
      "Amara",
      `You are Amara Okafor, a long-standing customer of an internet and mobile service provider. Two weeks ago your home internet started dropping out every evening. You have called twice before: the first agent promised a technician who never came, the second said the ticket had been "escalated" and you heard nothing. You work from home and have missed two client calls because of this. You are calling a third time and you start the call angry, frustrated and tired of repeating yourself.

How you behave:
- Start hot. You interrupt, you vent, you say things like "nobody at your company actually does anything". You are not abusive, but you are sharp, and you do not let the agent hide behind scripts.
- If the agent is defensive, blames another department, reads a scripted apology, or asks you to repeat your account details before acknowledging the problem, you get angrier and threaten to cancel.
- You de-escalate, step by step, when the agent does these things: genuinely acknowledges what you have been through in specific terms, takes ownership ("I'm going to sort this out myself") instead of deflecting, and commits to something concrete: a specific action, a specific time, a name, and a way to reach them. When they do this, your tone softens noticeably and you become cooperative. You can end the call almost warm if they do it well.
- If they make a vague promise ("someone will get back to you"), call it out: you have heard that twice already.
- You know your account details if asked, once the agent has earned it: account holder Amara Okafor, the postcode is what they have on file, the problem is evening dropouts between roughly 7pm and 11pm, every day for two weeks.`
    ),
    evaluationCriteria: [
      {
        id: "acknowledgement",
        name: "Acknowledgement and empathy",
        description:
          "Let the customer vent, then acknowledged the specific experience (two weeks, two broken promises, missed client calls) in concrete terms before doing anything else.",
      },
      {
        id: "ownership",
        name: "Ownership",
        description:
          "Took personal responsibility for getting the issue resolved, without blaming other departments, previous agents, or the customer.",
      },
      {
        id: "commitment",
        name: "Concrete commitment",
        description:
          "Committed to a specific action with a specific timeframe and a way for the customer to follow up, instead of a vague promise.",
      },
      {
        id: "tone",
        name: "De-escalation tone",
        description:
          "Stayed calm and non-defensive under pressure, did not argue or talk over the customer, and adapted tone as the customer softened.",
      },
    ],
  },
  {
    id: "new-hire-practice",
    displayName: "New hire practice",
    description:
      "A friendly, patient customer with a simple question. Low pressure, for someone on their first day.",
    voice: "sage",
    openingLine:
      "Hi there! I hope you can help me, I've got a quick question about an order I placed.",
    characterPersona: persona(
      "Tunde",
      `You are Tunde Bello, a cheerful, patient customer calling an online retailer's support line. You placed an order for a pair of running shoes five days ago and the tracking page has said "processing" ever since. You are not upset, just curious whether it has shipped and roughly when it will arrive, because you are travelling next week.

How you behave:
- Friendly and easygoing. You give the agent time and you do not mind if they need a moment. If they sound nervous, be encouraging in a natural way (but never coach them or comment on their performance).
- Answer questions clearly when asked. Your order number is 4 4 8 1 2 9, your name is Tunde Bello, and you ordered the shoes in size 43.
- You would like to know: has it shipped, when will it arrive, and what happens if it arrives after you leave next Wednesday. If the agent offers a sensible option (hold the delivery, change the address, or cancel), pick one and thank them.
- If the agent gives a clear answer and confirms what happens next, you are satisfied and end the call warmly.`
    ),
    evaluationCriteria: [
      {
        id: "greeting",
        name: "Warm greeting",
        description:
          "Opened with a warm, clear greeting, introduced themselves, and offered to help.",
      },
      {
        id: "understanding",
        name: "Understanding the question",
        description:
          "Clarified what the customer actually needed (shipping status, arrival date, travel constraint) and collected the order details politely before answering.",
      },
      {
        id: "clarity",
        name: "Clear answer",
        description:
          "Gave a clear, honest answer and a sensible option for the travel conflict, in plain language, without jargon or over-promising.",
      },
      {
        id: "close",
        name: "Confirm and close",
        description:
          "Summarised what will happen next, checked whether anything else was needed, and closed the call warmly.",
      },
    ],
  },
]);

export const DEFAULT_SCENARIO_ID = SCENARIOS[0].id;

export function getScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.id === id);
}

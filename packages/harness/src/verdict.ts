/**
 * The verdict contract shared by hook mode, driver mode, and the Pi
 * extension: prompt builders plus a fail-closed parser. The evaluator
 * generation must reply with exactly one JSON object; anything else is
 * `unreadable`, which callers treat as a pause, never as `met`.
 */
export const VERDICTS = ["met", "not_met", "impossible"] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface ParsedVerdict {
  readonly verdict: Verdict | "unreadable";
  readonly reason: string;
}

const MAX_EVIDENCE_CHARS = 12_000;

function tail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max);
}

/** The worker turn prompt for driver mode: condition first, last evaluator reason second. */
export function workerPrompt(condition: string, priorReason?: string): string {
  const lines = [
    "Work on the following goal. Make concrete progress in the files in front of you, run the project's checks, and finish with a short summary of what changed and what evidence shows.",
    "",
    `Goal: ${condition}`,
  ];
  if (priorReason) lines.push("", `An evaluator judged the previous attempt not met for this reason: ${priorReason}`, "Address that reason directly in this attempt.");
  return lines.join("\n");
}

/** The evaluator prompt: judge only the supplied evidence, reply with one verdict object and nothing else. */
export function evaluatorPrompt(condition: string, evidence: string): string {
  return [
    "You are the evaluator for a coding goal. Do not use tools. Judge only the evidence below.",
    `Goal condition: ${condition}`,
    "",
    "Evidence (the worker's last reply):",
    tail(evidence.trim() || "(the worker produced no text)", MAX_EVIDENCE_CHARS),
    "",
    'Reply with exactly one JSON object and nothing else: {"verdict":"met"|"not_met"|"impossible","reason":"<one or two sentences citing the evidence>"}',
    "`met` only when the evidence shows the condition holds. `impossible` only when the condition cannot be met as stated. Otherwise `not_met` with the concrete gap.",
  ].join("\n");
}

/** Extract the verdict object from an evaluator reply. Echoes, prose, and partial JSON are `unreadable`. */
export function parseVerdict(text: string): ParsedVerdict {
  const start = text.indexOf("{");
  if (start === -1) return { verdict: "unreadable", reason: "evaluator reply contained no JSON object" };
  let depth = 0;
  let end = -1;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end === -1) return { verdict: "unreadable", reason: "evaluator reply JSON object was unterminated" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { verdict: "unreadable", reason: "evaluator reply JSON did not parse" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { verdict: "unreadable", reason: "evaluator reply was not a JSON object" };
  }
  const record = parsed as Record<string, unknown>;
  const verdict = record.verdict;
  const reason = typeof record.reason === "string" ? record.reason.trim() : "";
  if (verdict !== "met" && verdict !== "not_met" && verdict !== "impossible") {
    return { verdict: "unreadable", reason: `evaluator verdict field was ${JSON.stringify(verdict)}` };
  }
  if (!reason) return { verdict: "unreadable", reason: "evaluator verdict had no reason" };
  return { verdict, reason };
}

/** The continuation prompt a not_met verdict puts in front of the worker. */
export function continuationReason(condition: string, reason: string, turn: number): string {
  return `The goal is not met yet (turn ${turn}). Evaluator: ${reason} Keep working on the goal condition: ${condition}`;
}

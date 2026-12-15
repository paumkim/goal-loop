/**
 * Arm-time planner role. A raw `/goal` body — often a pasted block from another model — is distilled by the reused
 * Evaluator child into one concise, self-contained condition before the worker ever sees it. That same distilled
 * text is the kickoff AND the armed condition: there is no second, JSON-shaped authority that could disagree with it.
 * The requester's own words are kept only as a folded provenance line in the transcript. Planning is a generation
 * kind, not a second registered agent; the contract below rides in the request text.
 *
 * The planner is deliberately cheap: one short plain-text reply, no tools, no transcript, no heuristics. Every
 * /goal body runs it so the parent stays parked until the subagent's summary report lands — including short
 * single-line bodies, which used to arm directly and wake the parent before any planner ran.
 */
/**
 * Completion-kind marker for the arm-time plan generation on the shared Evaluator child. It is NOT an agent id:
 * only the Evaluator is registered with the host. The wake guard suppresses completions tagged with the evaluator
 * agent id, so the plan generation is tagged with this non-agent marker instead — otherwise its completion would
 * be swallowed and the owner's first `/goal` work turn would never wake (SPEC: goal-flow-e2e-reliability).
 */
import { safeCutIndex } from "../core/foundation/text-boundary.ts"

export const PLAN_COMPLETION_KIND = "goal-loop-plan"

/** Hard ceiling on the distilled condition. Long enough for a real task, short enough to never bloat a turn. */
export const PLANNED_CONDITION_MAX_CHARS = 2_000
/** At or under this many code points, with no pasted structure, a goal is already clear: arm it without a child. */
export const PLAN_SKIP_MAX_CHARS = 240

export const PLANNER_SYSTEM_PROMPT = `You convert a raw goal request into one concise, self-contained condition for an autonomous worker.

Reply with exactly two lines and nothing else. Line 1 is the condition. Line 2 is the scope:
<one to three concrete sentences>
SCOPE: trivial or code

Rules:
- Keep the requester's actual intent. Drop pasted explanations, meta-talk, old instructions and tool chatter.
- The condition must stand alone: a fresh worker with no other context can act on it.
- "trivial" is a conversational reply or a one-off answer. "code" creates or changes files.
- Keep the condition under 400 characters unless the request genuinely needs more.
- Plain text only: no JSON, no markdown, no prose around the two lines.`

/**
 * The full child prompt: role and output contract + raw body. The arm-time plan runs on the same reused Evaluator
 * child as the verdict and loop steps, so the generation must carry the planner's own contract in its text instead
 * of relying on a separate agent's system prompt.
 */
export function planGoalRequest(raw: string): string {
  return `${PLANNER_SYSTEM_PROMPT}\n\nTurn the raw goal below into that condition.\n\n<raw>\n${raw}\n</raw>`
}

export interface PlannedGoal {
  readonly text: string
  readonly scope: "trivial" | "code"
}

/**
 * Parse a planner reply into the one condition text plus its small scope tag. The condition is plain text; the
 * only structured part is a trailing `SCOPE:` line. A missing scope defaults to `code` (a goal that reached the
 * planner likely needs work; `trivial` would let the judge accept a direct answer); an empty condition returns
 * undefined so the caller arms the raw goal instead. A code fence around the reply is tolerated.
 */
export function parsePlanReply(text: string): PlannedGoal | undefined {
  const lines = text.split(/\r?\n/)
  let scope: "trivial" | "code" = "code"
  let scopeIndex = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    const found = /^\s*SCOPE:\s*(trivial|code)\s*$/i.exec(lines[i] ?? "")
    if (found) {
      scope = found[1]!.toLowerCase() === "code" ? "code" : "trivial"
      scopeIndex = i
      break
    }
  }
  let condition = (scopeIndex < 0 ? lines : lines.filter((_, index) => index !== scopeIndex)).join("\n").trim()
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```\s*$/.exec(condition)
  if (fenced) condition = fenced[1]!.trim()
  if (!condition) return undefined
  return { text: condition.slice(0, safeCutIndex(condition, PLANNED_CONDITION_MAX_CHARS)), scope }
}

/** Classification helper retained for callers/tests: it no longer gates arming — every /goal parks on the planner. */
export function needsDistillation(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (/[\r\n]/.test(trimmed) || /```/.test(trimmed) || /<\/?[A-Za-z][\w-]*[\s>]/.test(trimmed)) return true
  return [...trimmed].length > PLAN_SKIP_MAX_CHARS
}

/**
 * Keep the user's own words as one bounded provenance line, never as a competing kickoff or condition. Pasted
 * blocks are flattened and capped so a long raw body cannot dominate the distilled first turn.
 */
export function provenanceLine(text: string, raw: string): string {
  const source = raw.trim()
  if (!source || text.trim() === source) return ""
  const flat = source.replace(/\s+/g, " ")
  return `Original request (provenance only): ${flat.slice(0, safeCutIndex(flat, 500))}`
}

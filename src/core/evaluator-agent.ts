import { memoizeBounded } from "./format.ts"
import { parseVerdict } from "./verdict.ts"

/**
 * The fixed, machine-readable report the evaluator emits. Both the agent identity prompt and every
 * per-verdict request use this one block, so the harness always reads the same authoritative `Verdict:` line.
 * The goal-loop variant adds the auto-plan notice; only the evaluator child session ever sees either.
 */
export const EVALUATOR_REPORT_TEMPLATE = [
  `Condition: <copy the text inside <condition> above verbatim>`,
  `Verdict: met | not_met | impossible`,
  `Evidence: <fresh tool output from this turn; write none when absent, never narration>`,
  `Reason: <one or two sentences>`,
  `Next: <one concrete instruction to the parent when not_met; otherwise none>`,
].join("\n")

export const GOAL_LOOP_REPORT_TEMPLATE = [
  EVALUATOR_REPORT_TEMPLATE,
  ``,
  `On Verdict: met the harness auto-plans the next goal in this evaluator session; emit only this report.`,
].join("\n")

/**
 * The evaluator as a first-class agent type shipped by the plugin.
 *
 * A verdict is produced by the harness's one real OpenCode subagent child of this agent, created with the working
 * session as its parent and reused for every verdict and loop generation. No fresh top-level session is spawned for
 * evaluation, and no queued completion report is admitted into the worker's transcript. This module is the single
 * source of truth for the agent's id, its task label and its system prompt; the long evidence matrix / output
 * contract stays in the per-verdict rubric (core/prompts.ts), byte-identical. The child's own text goes straight to
 * `verdictFromNativeReport`; the old native-report routing helpers were removed with the legacy worker-delegation
 * path.
 */

export const EVALUATOR_AGENT_ID = "evaluator"
export const EVALUATOR_AGENT_TITLE = "evaluator"

/** True for a native `<subagent>` completion report from the given plugin-owned agent. */
export function isSubagentReport(metadata: unknown, agentID: string): boolean {
  if (!metadata || typeof metadata !== "object") return false
  const m = metadata as Record<string, unknown>
  return m.source === "subagent" && typeof m.agent === "string" && m.agent.toLowerCase() === agentID.toLowerCase()
}

/** True for a native `<subagent>` completion report whose agent was the goal-loop evaluator. */
export function isEvaluatorReport(metadata: unknown): boolean {
  return isSubagentReport(metadata, EVALUATOR_AGENT_ID)
}

interface NativeReportCandidate {
  readonly key: string
  readonly body: string
  readonly state: string
}

/** Precompiled once: the JSON-ish fallback alias pattern used by `echoedCondition`. Stateless (no /g), so repeated `.exec` is safe. */
const ECHO_KEYS_PATTERN = /"(?:condition|condition_echo|echo|goal)"\s*:\s*"((?:[^"\\]|\\.)*)"/i

/**
 * Pull the echoed condition out of a verdict body. The host's request asks for a `condition` field; tolerate the
 * common aliases and a JSON-ish (strict parse failed) body so a well-behaved judge is not rejected on syntax.
 * `undefined` means the field is absent; an explicitly present but empty field returns `""` so the verdict gate
 * can reject it as stale instead of scoring a harness-injected bare request as this turn's verdict.
 */
export function echoedCondition(body: string): string | undefined {
  let value: unknown
  try { value = JSON.parse(body) } catch { value = undefined }
  const keys = ["condition", "condition_echo", "echo", "goal"] as const
  if (value && typeof value === "object") {
    for (const key of keys) {
      const v = (value as Record<string, unknown>)[key]
      if (typeof v === "string") return v.trim()
    }
  }
  const match = ECHO_KEYS_PATTERN.exec(body)
  if (match?.[1] !== undefined) return match[1].replace(/\\n/g, "\n").replace(/\\"/g, '"')
  // The report template uses a plain `Condition:` line, not a JSON field.
  const line = /^condition\s*:\s*(.+)$/im.exec(body)
  return line?.[1]?.trim()
}

/**
 * Keys from an unrelated evaluation contract (a site i18n / pricing / presale review rubric) that a free-tier
 * judge can return verbatim when the gateway replays a cached completion from another session. A goal-loop
 * verdict never carries these keys; their presence means the report is not this turn's verdict at all.
 */
const FOREIGN_VERDICT_KEYS = ["rests_on", "target_files", "observed_evidence", "verified_this_turn"] as const

/** Only an authoritative `verdict` / `met` field may decide a goal. `status` / `result` belong to foreign rubrics.
 * The report template's `Verdict: met` line is machine-readable; JSON verdicts stay accepted. */
export const AUTHORITATIVE_VERDICT_KEY = /(?:"verdict"|"met"|\bverdict\b)\s*:/i

/** Compiled once at module load: `isForeignVerdict` runs on every native verdict and regex construction is not free. */
const FOREIGN_VERDICT_PATTERNS = FOREIGN_VERDICT_KEYS.map((key) => new RegExp(`"${key}"\\s*:`, "i"))

function isForeignVerdict(body: string): boolean {
  return FOREIGN_VERDICT_PATTERNS.some((pattern) => pattern.test(body))
}

/** Normalize text for echo comparison: case/punctuation/whitespace-insensitive, unicode letters and digits kept. */
/**
 * Echo normalization is pure, but the NFKC pass plus Unicode punctuation fold is not cheap, and the
 * same armed condition is echoed by many verdicts in a session. A bounded memo keyed by the raw text
 * turns a repeat into one lookup. Unbounded growth is impossible (the map is capped).
 */
/** Bounded memo ceiling: echo folding is pure, so an evicted entry is recomputed rather than retained forever. */
const ECHO_MEMO_LIMIT = 2048
const normalizeEcho = memoizeBounded((text: string): string => text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim(), ECHO_MEMO_LIMIT)

/**
 * Token-overlap match on two already-extracted echoes. A free-tier judge sometimes replays a verdict from another
 * session; its echo names that other goal, so the caller rejects it instead of advancing the wrong condition.
 * Identical / contained echoes and close token overlap (paraphrase or truncation by a small model) are accepted;
 * a different condition has near-zero overlap. Split out so a verdict can parse the echo once and reuse it.
 */
export function echoMatches(echo: string, expected: string): boolean {
  const a = normalizeEcho(echo)
  const b = normalizeEcho(expected)
  if (!a || !b) return false
  if (a === b || a.includes(b) || b.includes(a)) return true
  const tokens = new Set(a.split(/\s+/).filter(Boolean))
  const expectedTokens = b.split(/\s+/).filter(Boolean)
  let shared = 0
  for (const token of expectedTokens) if (tokens.has(token)) shared++
  return shared / Math.max(expectedTokens.length, 1) >= 0.6
}

/** One bounded preview of a raw judge body for error messages. Single home so every fail-closed path clips at the same width. */
const MAX_BODY_PREVIEW = 500
const bodyPreview = (body: string): string => body.slice(0, MAX_BODY_PREVIEW)

/**
 * Turn a native report into the verdict. A failed, unreadable or stale-condition report *throws* so
 * `Evaluator.evaluate` fails closed with `not_met`, rather than scoring a dead or wrong-goal judge as a `met`.
 * When `expectedCondition` is supplied, an echo that is present must match it — including an explicitly empty one
 * (a harness-injected bare request), which now fails closed. A judge that omits the echo field altogether is still
 * accepted — rejecting every echo-less verdict stalled the loop with `not_met` on every turn, which is worse than a
 * bounded staleness risk.
 */
export function verdictFromNativeReport(candidate: NativeReportCandidate, expectedCondition?: string) {
  if (candidate.state === "error") throw new Error(`evaluator subagent failed: ${bodyPreview(candidate.body)}`)
  // A gateway cache replay can deliver a complete verdict for a *different* goal. It carries a foreign rubric's
  // keys (rests_on/target_files/...) and uses `status` instead of `verdict`. Without these guards parseVerdict
  // would happily read its `status: "met"` as a real met and advance the wrong condition. Fail closed instead.
  if (isForeignVerdict(candidate.body)) {
    throw new Error(`evaluator subagent returned a verdict from a different evaluation contract: ${bodyPreview(candidate.body)}`)
  }
  if (!AUTHORITATIVE_VERDICT_KEY.test(candidate.body)) {
    throw new Error(`unreadable verdict: evaluator subagent returned no authoritative verdict/met field (status/result are not verdicts): ${bodyPreview(candidate.body)}`)
  }
  // Parse the echo once. The old code called `echoedCondition` up to three times on the same body —
  // three JSON.parse attempts per verdict — and the message used a separately re-parsed value. A single
  // binding is behavior-identical (same message) and removes the redundant work.
  const echoed = expectedCondition === undefined ? undefined : echoedCondition(candidate.body)
  if (expectedCondition !== undefined && echoed !== undefined && !echoMatches(echoed, expectedCondition)) {
    throw new Error(
      `evaluator subagent judged a stale condition: expected ${JSON.stringify(expectedCondition.slice(0, 160))}, ` +
      `report echoed ${JSON.stringify(echoed.slice(0, 160))}`,
    )
  }
  const parsed = parseVerdict(candidate.body)
  if (parsed) return parsed
  throw new Error(`evaluator subagent returned an unreadable verdict: ${bodyPreview(candidate.body)}`)
}

/**
 * Identity prompt for the `evaluator` agent. One short role statement plus the report the parent will read as a
 * normal subagent summary; the per-turn request supplies the condition and evidence. No tools (deny-all plus the
 * generate hook), so asking for commands would only produce an empty reply. The opening sentence is matched by the
 * context hook that trims other providers' system prefix, so keep it verbatim.
 */

export const EVALUATOR_SYSTEM_PROMPT = `You are the Evaluator, a subagent shipped by the goal-loop plugin. You judge one armed completion condition and report the result to the parent that delegated you.

You receive one evaluation request with the condition to judge and a short summary of the parent's work this turn. You have no tools: judge only from that request. The text inside <condition> is the only goal that exists for this verdict. Conditions in project docs, earlier verdicts, goal continuations, other sessions or the transcript belong to different goals — never judge or name them.

Fill in exactly this report template — no preamble, no extra lines:

${EVALUATOR_REPORT_TEMPLATE}

The Verdict line is read by the harness, so emit it once and use one of the three tokens exactly. Report the template only — no preamble, no questions.`

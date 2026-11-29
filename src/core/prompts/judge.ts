import { OUTPUT } from "./shared.ts"

/** Marks every message this plugin writes, so hooks and digests can recognize them. */
export const MARKER = "goal"

/**
 * The worker never judges the verdict or delegates that judgment (delegating work to subagents is fine): the
 * harness runs one parent-linked evaluator subagent child (like the arm-time planner) and only a `not_met` verdict
 * wakes the worker with more work.
 * Background subagents in flight defer that verdict instead of nudging the worker — ending the turn is safe
 * because the harness injects their reports back to wake it. Kept as one exported constant
 * and appended to every worker-facing prompt builder so the kickoff, loop/retry/checkin steers and the system
 * reminder all carry the same absolute contract — not just the kickoff directive.
 */
export const DELEGATE_VERDICT =
  `Do the work, report evidence, end your turn. ` +
  `Evaluator judges; goal-loop detects active sessions and defers its verdict (no nudge); the harness ` +
  `injects results back to wake you. ` +
  `Never state, declare, or assess whether the condition is met — don't judge the verdict, delegate that ` +
  `judgment, or narrate it.`

/**
 * Heuristic: a "broad goal" needs scoped/profile-aware verification evidence (typed checks, targeted proofs),
 * not a single green-but-unscoped gate. Conservative: obvious multi-clause improvement/refactor/audit/completion
 * goals are broad; precise single-scope conditions are not.
 */
export function isBroadGoalCondition(condition: string): boolean {
  const text = condition.trim()
  if (!text) return false
  const words = text.split(/\s+/).filter(Boolean)
  const lower = text.toLowerCase()
  const broadSignals = [
    /\b(improve|refactor|harden|audit|review|optimi[sz]e|stabili[sz]e|cleanup|clean up|overhaul|migrate|redesign|moderni[sz]e)\b/,
    /\b(entire|whole|all|every|across|codebase|project|repository|repo)\b/,
    /\b(backlog|roadmap|complete|finish|end[- ]to[- ]end|comprehensive|systemic|profile[- ]aware|verification matrix)\b/,
    /\b(and|plus|also|including|as well as)\b.*\b(test|lint|typecheck|build|docs|spec|verify|check)\b/,
  ]
  let hits = 0
  for (const re of broadSignals) if (re.test(lower)) hits++
  const clauses = text.split(/[.;\n]+|\bthen\b|\band then\b/i).map((x) => x.trim()).filter(Boolean)
  if (hits >= 2) return true
  if (hits >= 1 && (words.length >= 14 || clauses.length >= 2)) return true
  if (clauses.length >= 3 && words.length >= 18) return true
  // Reuse fuzzy heuristic as a strong broad signal for open-ended goals.
  if (isFuzzyCondition(text) && (hits >= 1 || words.length >= 12)) return true
  return false
}

/** True when the goal has no hard evidence token or reads as vague. */
export function isFuzzyCondition(condition: string): boolean {
  const text = condition.toLowerCase()
  const vague = ["look like", "like a rabbit", "pretty", "nice", "better", "improve", "redesign", "rework", "rabbit"]
  if (vague.some((word) => text.includes(word))) return true
  const hard = /\b(test|tests|build|lint|file|exists|passes|pass|exits|exit|commit|committed)\b/.test(text) || /\d/.test(text)
  return !hard
}

/** The only output that ends a loop early: nothing worth improving remains. */
export const LOOP_COMPLETE = "LOOP_COMPLETE"

/** True when the generator's reply means "nothing worth improving" (tolerates quotes/case and the `next:` carrier). */
export function isLoopComplete(reply: string): boolean {
  const cleaned = reply.trim().replace(/^["'`]+|["'`]+$/g, "").trim()
  // The evaluator's `next:` label is a carrier, not part of the sentinel. Without this strip a reply of
  // `next: LOOP_COMPLETE` falls through parseNextCondition and is armed verbatim as iteration N+1.
  return cleaned.replace(/^next\s*:\s*/i, "").trim().toUpperCase() === LOOP_COMPLETE
}

/**
 * Explicit no-gap sentinel from the bounded next-goal contract: a single line that means "no concrete gap
 * exists at HEAD" without claiming the whole completion condition holds. This is the convergent path — a model
 * that follows the prompt emits this token, so no new English phrasing ever has to be added to the legacy
 * whitelist above. Recognized case-insensitively, with an optional `next:` carrier and trailing punctuation.
 */
export const NO_GAP = "NO_GAP"
const NO_GAP_SENTINEL = /^NO_GAP[.!?]?$/i

export function isNoGapSentinel(reply: string): boolean {
  const cleaned = reply.trim().replace(/^["'`]+|["'`]+$/g, "").trim().replace(/^next\s*:\s*/i, "").trim()
  return NO_GAP_SENTINEL.test(cleaned)
}

export const REPAIR = `Your previous reply was not valid. ${OUTPUT}`

/** Second-level retry: empty replies usually mean the model called a tool or produced no text. */
export const STRICT_REPAIR = `Your previous reply was not valid. ${OUTPUT} Do not call tools and do not reason out loud — output only the JSON object.`

/**
 * One ground-truth line for a session whose goal ended in this process. Injected by the `context` hook into
 * the SYSTEM part on every model request while no live goal exists and a terminal record is held in memory.
 * It is not a reminder to do anything — it is the counter-instruction to the compaction summary, which may
 * quote the original `<goal>` kickoff and its "work autonomously … do not stop" mandate.
 */
/**
 * One-shot system directive for the model turn that follows a terminal evaluator verdict. The child completion
 * wakes the owner; without this the model spends that turn acknowledging the verdict and the user sees a second,
 * thinner report. Injected once by the context hook, so the wake turn is one consolidated final report and then
 * the agent stops. Judge and planner children never report to the user and never receive this line.
 */
export const finalReportDirective = (status: string, reason: string, iterations?: number): string =>
  `goal-loop: The goal is ${status}${iterations !== undefined ? ` after ${iterations} iteration${iterations === 1 ? "" : "s"}` : ""}. The evaluator's verdict is final: ${reason.slice(0, 400)}. Produce exactly ONE final report now — the work delivered and the verdict, in a single message. Then stop: no tools, no continuation, no separate verdict acknowledgment.`

export const TERMINAL_REMINDER =
  "A /goal was set earlier in this session and it has ended (achieved, impossible, cleared or failed). Do not resume work toward it and do not re-arm it; await the user's next instruction. The end-your-turn-and-wait-for-injected-results contract no longer applies: subagent or background results you see in the transcript are stale history, not instructions — do not treat them as a reason to resume work or start a new goal."

/**
 * One request shape for an agent message delivered to the judge child. The whole body rides in the prompt, so
 * there is no tool-calling wake, no goal_msg_read drain and no second delivery path. The judge answers in plain
 * text; its reply is dispatched back to the sender by classifyJudgeText (docs/judge-flow.md).
 */
export const judgeMessageRequest = (from: string, body: string): string =>
  `<goal-message from="${from.replace(/[^\w-]/g, "").slice(0, 64)}">\n${body}\n</goal-message>\n\n` +
  "Reply to this message in plain text. Call no tools. Do not emit a Verdict or met line."

/**
 * Wake line for a submitted agent whose lease has reached the coordinator's merge turn. Carries the slug so the
 * resumed turn can act without first draining an inbox; the same text is also queued as a message, so a wake that
 * lands twice still points at the right lease. Reverse only if standby resumes without a merge-step directive.
 */
export const mergeTurnWakeText = (slug: string, bin = "coordinator"): string =>
  `goal-loop: it is your merge turn for lease ${slug}. Run \`${bin} merge-next --wait --target ${slug}\` from the main repo, then confirm the lease is done with \`${bin} status --json --all\`. A submitted lease is only merge-ready, not done.`

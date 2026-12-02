// Scheduled abstention retry: a gate abstention for timing (no fresh evidence yet / parent active
// without summary) re-reads the transcript on a short bounded timer. Moved verbatim from
// evaluation.ts; names, timing, bound and guards are unchanged. (`empty-condition` and
// `nested-headless` are deliberate permanent abstentions and never schedule; `active-sessions`
// uses the busy-deferral path in evaluation.ts plus abstention immediate re-check, not this timer.)
import { errorMessage } from "../../../core/errors/index.ts"
import type { GoalRecord } from "../../../core/foundation/types.ts"
import type { Runtime } from "../state.ts"
import { ABSTENTION_RETRY_MS, MAX_ABSTENTION_RETRIES } from "../loop.ts"
import { evaluate, type EvalHost } from "../evaluation.ts"

/**
 * Schedule the scheduled abstention retry for evidence abstentions (`no-fresh-evidence` /
 * `parent-active-no-summary`): re-read on a short bounded timer so the goal is judged without a
 * new user prompt. Bounded by MAX_ABSTENTION_RETRIES; no-op for other abstention kinds.
 */
export function scheduleAbstentionRetry(host: EvalHost, record: GoalRecord, runtime: Runtime, sessionID: string, tools: number, abstain: string): void {
  if (abstain !== "no-fresh-evidence" && abstain !== "parent-active-no-summary") return
  const attempt = runtime.abstentionRetries ?? 0
  if (attempt < MAX_ABSTENTION_RETRIES) {
    runtime.abstentionRetries = attempt + 1
    host.schedule(runtime, ABSTENTION_RETRY_MS, () => {
      void evaluate(host, record, runtime, ++runtime.epoch, tools, true).catch((error) =>
        host.deps.log.error("abstention re-evaluation failed", { sessionID, error: errorMessage(error) }))
    })
  }
}

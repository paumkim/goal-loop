// Scheduled evaluator-failure retry: a throwing judge re-arms evaluation with capped exponential
// backoff, pauses on usage-limit, or settles terminal at maxRetries. Moved verbatim from
// evaluation.ts; name, signature, backoff and guards are unchanged.
import { errorMessage, isUsageLimitError } from "../../../core/errors/index.ts"
import type { GoalRecord } from "../../../core/foundation/types.ts"
import { formatDuration, truncate } from "../../../core/ui/format.ts"
import type { Runtime } from "../state.ts"
import { backoffMs, REEVALUATE_BASE_MS } from "../loop.ts"
import { handleUnusableVerdict } from "../evaluation-failure.ts"
import { evaluate, type EvalHost } from "../evaluation.ts"

export function evaluationFailed(host: EvalHost, record: GoalRecord, runtime: Runtime, tools: number, error: unknown): void {
  const { log } = host.deps
  log.warn("goal evaluation failed", { sessionID: record.sessionID, error: errorMessage(error) })
  // An unreadable/foreign report or a judge the user cancelled is not a `not_met` to continue from: pause with
  // the diagnostic instead of re-arming the worker against a judge that cannot be repaired.
  if (handleUnusableVerdict(host, record, error)) return
  const usageLimit = isUsageLimitError(error)
  record.retries++
  // A free-tier usage/rate limit is provider/account state, not a fault another retry from this session can
  // clear. PAUSE the goal and wait for a user message to resume.
  if (usageLimit) {
    const reason = `Free usage limit reached — the judge child hit the provider's quota. Set a separate evaluator.model or wait for the quota window to reset, then send a message to resume.`
    void host.pause(record, reason, "usage_limit")
    return
  }
  if (host.deps.config.maxRetries > 0 && record.retries >= host.deps.config.maxRetries) {
    const reason = `Goal failed after ${record.retries} consecutive evaluator failures (last: ${truncate(errorMessage(error), 120)}). Lower evaluator.timeoutMs, check provider connectivity, or raise maxRetries.`
    record.failureLabel = "evaluator retries exhausted"
    void host.settleTerminal(record, "failed", { kind: "failed", level: "error", title: "Goal failed", reason })
    return
  }
  const delay = backoffMs(REEVALUATE_BASE_MS, 3, record.retries - 1)
  host.commit(record)
  host.notify(record.sessionID, "retry", "warning", "Goal still active", `Evaluator failed (${truncate(errorMessage(error), 120)}); retrying in ${formatDuration(delay)}.`)
  host.schedule(runtime, delay, () => {
    if (host.goals.get(record.sessionID) !== record || record.status !== "active" || host.running.has(record.sessionID)) return
    void evaluate(host, record, runtime, ++runtime.epoch, tools, true).catch((e) => log.error("re-evaluation failed", { error: errorMessage(e) }))
  })
}

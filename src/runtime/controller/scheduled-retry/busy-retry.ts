// Scheduled busy retry/recovery: bounded re-arming when background-state resolution fails, and the
// re-attempt that re-reads background work for a deferred turn. Moved verbatim from evaluation.ts;
// names, signatures, timing and guards are unchanged.
import { MAX_BUSY_RETRIES } from "../../../core/foundation/config.ts"
import { errorMessage } from "../../../core/errors/index.ts"
import type { GoalRecord } from "../../../core/foundation/types.ts"
import { formatDuration } from "../../../core/ui/format.ts"
import type { BackgroundWork } from "../../ports.ts"
import type { Runtime } from "../state.ts"
import { backoffMs, RETRY_BASE_MS } from "../loop.ts"
import { defer, ensureDeferredState, evaluate, logStaleDrop, type EvalHost } from "../evaluation.ts"

/** Retry background-state resolution with bounded backoff when a busy check fails. */
export function scheduleBusyRetry(host: EvalHost, record: GoalRecord, runtime: Runtime): void {
  const sessionID = record.sessionID
  const attempt = runtime.busyRetries ?? 0
  // Past the fallback below nothing is left to retry: the next real event (drain, turn, prompt)
  // re-probes instead of restarting the ladder and its notices forever.
  if (attempt > MAX_BUSY_RETRIES) return
  if (attempt === MAX_BUSY_RETRIES) {
    host.deps.log.warn("busy-check retries exhausted; evaluating with carried tools", { sessionID })
    // Fall through to evaluate with whatever tools we have — better than hanging forever.
    const carried = runtime.carriedToolCalls
    runtime.carriedToolCalls = 0
    host.clearDeferred(runtime, record)
    // clearDeferred restarts the counter; the sentinel keeps this fallback one-shot.
    runtime.busyRetries = MAX_BUSY_RETRIES + 1
    void evaluate(host, record, runtime, ++runtime.epoch, carried, true).catch((e) => host.deps.log.error("fallback evaluation failed", { error: errorMessage(e) }))
    return
  }
  const delay = backoffMs(RETRY_BASE_MS, 4, attempt)
  runtime.busyRetries = attempt + 1
  host.notify(sessionID, "retry", "warning", "Goal still active", `Could not check background work state; retrying in ${formatDuration(delay)}.`)
  host.schedule(runtime, delay, () => {
    void retryDeferredBackgroundCheck(host, record, runtime).catch((error) => {
      host.deps.log.error("busy-check retry failed", { sessionID, error: errorMessage(error) })
    })
  })
}

/** Re-attempt busy/background resolution for a deferred turn (busy-check failure or drain retry). */
export async function retryDeferredBackgroundCheck(host: EvalHost, record: GoalRecord, runtime: Runtime): Promise<void> {
  const sessionID = record.sessionID
  if (host.isDisposed()) return
  if (host.goals.get(sessionID) !== record || record.status !== "active") return
  if (runtime.evaluating || host.running.has(sessionID)) return
  const epoch = ++runtime.epoch
  const work = await host.deps.background.busy(sessionID).catch((error): BackgroundWork | undefined => {
    host.deps.log.warn("goal busy check failed; will retry", { sessionID, error: errorMessage(error) })
    return undefined
  })
  if (host.stale(record, runtime, epoch)) {
    logStaleDrop(host, record, runtime, epoch, "busy-check retry")
    return
  }
  if (!work) {
    ensureDeferredState(host, record, runtime)
    scheduleBusyRetry(host, record, runtime)
    return
  }
  runtime.busyRetries = undefined
  if (work.subagents + work.shells > 0) {
    // Still busy: keep deferred state and arm a normal check-in schedule.
    ensureDeferredState(host, record, runtime)
    defer(host, record, runtime, work, 0)
    return
  }
  const carried = runtime.carriedToolCalls
  runtime.carriedToolCalls = 0
  host.clearDeferred(runtime, record)
  await evaluate(host, record, runtime, epoch, carried, true)
}

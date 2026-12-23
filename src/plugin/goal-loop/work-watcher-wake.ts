/**
 * Wake failure bookkeeping for the work-loop watcher.
 *
 * A failed wake restores its debt, so the next 5s tick used to retry it forever: a persistent
 * host failure burned tokens and the issue log instead of waiting. A lone failure still retries
 * at once; only a repeated fingerprint backs off, exponentially and capped at the park recheck.
 * The model and session branches live here too so the watcher stays under the source-size ratchet.
 */
import { errorSignature } from "../../core/errors/index.ts"
import { isSessionNotFoundError } from "../../core/provider/classify.ts"
import { classifyWorkModelFailure, failureInfoOf, PARK_RECHECK_MS, recordFailure, settleWake } from "./work-model.ts"
import type { WatcherLog, WorkWatchState } from "./work-watcher-types.ts"

/** A lone failure keeps the immediate retry; only a repeat is delayed. */
export const WAKE_RETRY_FREE_ATTEMPTS = 2
/** First delayed retry after repeated failures; doubles up to PARK_RECHECK_MS. */
export const WAKE_RETRY_BASE_MS = 30_000

/** The wake debt as it was before the claim, so a failed send can put it back. */
export interface WakeClaim {
  readonly reportSeen: boolean
  readonly idleSince: number | undefined
  readonly stepIndex: number
}

/**
 * Consecutive wake failures per session. The debt is restored on every failure, but once a
 * failure repeats the retry is delayed instead of hammering the host on every 5s tick. A
 * different error keeps the current backoff (never retries faster); a landed wake or a new
 * arm clears the run.
 */
export class WakeRetryLedger {
  private readonly attempts = new Map<string, number>()
  /** Fold one more failure in and return when the next attempt is allowed (undefined keeps it immediate). */
  next(sessionID: string, now: number): number | undefined {
    const count = (this.attempts.get(sessionID) ?? 0) + 1
    this.attempts.set(sessionID, count)
    const delayMs = Math.min(WAKE_RETRY_BASE_MS * 2 ** Math.max(count - WAKE_RETRY_FREE_ATTEMPTS - 1, 0), PARK_RECHECK_MS)
    return count <= WAKE_RETRY_FREE_ATTEMPTS ? undefined : now + delayMs
  }
  /** A wake landed, or the arm was replaced: the failure run is over. */
  clear(sessionID: string): void {
    this.attempts.delete(sessionID)
  }
}

export interface WakeFailureDeps {
  readonly sessions: Map<string, WorkWatchState>
  readonly retries: WakeRetryLedger
  readonly removeState: (sessionID: string, state?: WorkWatchState) => Promise<void>
  readonly saveState: (sessionID: string, state: WorkWatchState) => Promise<void>
  readonly now: () => number
  readonly log: WatcherLog
}

/**
 * The send failed. A deleted session is disarmed for good; a model-level rejection counts a
 * strike and waits a full idle minute instead of hammering the same dead model; anything else
 * restores the owed wake and, once the same failure repeats, backs off exponentially.
 */
export function settleWakeFailure(deps: WakeFailureDeps, sessionID: string, state: WorkWatchState, modelKey: string | undefined, claim: WakeClaim, error: unknown): void {
  const current = deps.sessions.get(sessionID)
  if (isSessionNotFoundError(error)) {
    // A stop()/re-arm that landed during the send owns the newer intent: leave its write
    // alone and report nothing (the same guard as reconcileLiveModel and ensureWakeModel).
    if (current !== state) return
    deps.sessions.delete(sessionID)
    void deps.removeState(sessionID, state)
    deps.log.warn("goal work-loop wake failed: session not found, disarmed", { sessionID, error: errorSignature(error) })
    return
  }
  // stop()/arm() may have replaced the state while the send was in flight: restoring the
  // old debt into a newer arm would make it wake immediately with stale evidence.
  if (current !== state) {
    deps.log.warn("goal work-loop wake failed", { sessionID, error: errorSignature(error) })
    return
  }
  const modelFailure = classifyWorkModelFailure(failureInfoOf(error))
  // One fold, used by both branches below: the report that landed during the send stays seen.
  const reportSeen = current.reportSeen || claim.reportSeen
  if (modelFailure !== undefined && modelKey !== undefined) {
    deps.retries.clear(sessionID)
    current.health = recordFailure(current.health, modelKey, modelFailure, deps.now())
    current.reportSeen = reportSeen
    current.idleSince = deps.now()
    current.stepIndex = claim.stepIndex
    void deps.saveState(sessionID, current)
    deps.log.warn("goal work-loop wake failed on model error", { sessionID, model: modelKey, error: errorSignature(error) })
    return
  }
  // Keep anything newer that landed during the failed send (a fresh report, a new idle stamp).
  // The step rolls back too: the wake never landed, so its step must be re-offered, not skipped.
  current.reportSeen = reportSeen
  current.idleSince = current.idleSince ?? claim.idleSince
  current.stepIndex = claim.stepIndex
  current.health = settleWake(current.health)
  current.health = { ...current.health, blockedUntilMs: deps.retries.next(sessionID, deps.now()) }
  void deps.saveState(sessionID, current)
  // With the backoff in place this runs at most a handful of times per hour, not every tick.
  deps.log.warn("goal work-loop wake failed", { sessionID, blockedUntilMs: current.health.blockedUntilMs, error: errorSignature(error) })
}

// Plumbing the rest of the state machine builds on: runtime bookkeeping, the epoch invalidation rule and
// timers. Extracted as free functions over a narrow host so the facade and every module share one
// implementation. The durable-write + publish paths (commit/emit/notify) stay on the facade.
import type { GoalRecord } from "../../core/foundation/types.ts"
import type { ControllerDeps, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the plumbing helpers reach back into. `commit`/`emit` stay on the facade
 * (their disposal predicate is pinned there); this module bookkeeps runtimes and invalidates in-flight work.
 */
export interface PersistenceHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  isDisposed(): boolean
  commit(record: GoalRecord): Promise<void>
  emit(record: GoalRecord): void
}

/** Lazily create the volatile per-session runtime so tool events before the first execution-end are counted. */
export function runtime(host: PersistenceHost, sessionID: string): Runtime {
  let rt = host.runtimes.get(sessionID)
  if (!rt) {
    rt = { sessionID, epoch: 0, toolCalls: 0, carriedToolCalls: 0, evaluating: false, awaitingExecution: false, dropStragglerSucceeded: false, planning: false, heartbeating: false, waitingPaint: false }
    host.runtimes.set(sessionID, rt)
  }
  return rt
}

/** Fresh runtime for a new goal; keeps the tool counter of a turn already in flight. */
export function reset(host: PersistenceHost, sessionID: string): void {
  const previous = host.runtimes.get(sessionID)
  if (previous) invalidate(host, previous)
  host.runtimes.set(sessionID, {
    sessionID,
    epoch: (previous?.epoch ?? 0) + 1,
    toolCalls: previous?.toolCalls ?? 0,
    carriedToolCalls: 0,
    evaluating: false,
    awaitingExecution: false,
    dropStragglerSucceeded: false,
    planning: false,
    heartbeating: previous?.heartbeating ?? false,
    waitingPaint: false,
  })
}

/**
 * Deferred background-wait state must not survive resume, failure, interrupt, pause or finish. `waiting`
 * rides the snapshot off the runtime `deferredSince` and its persisted twin `waitingSince`; drop the twin
 * and announce the flip when one actually happened.
 */
export function clearDeferred(host: PersistenceHost, rt: Runtime, record?: GoalRecord): void {
  const wasWaiting = rt.deferredSince !== undefined || record?.waitingSince !== undefined
  rt.deferredSince = undefined
  rt.carriedToolCalls = 0
  rt.lastCheckinAt = undefined
  rt.busyRetries = undefined
  if (!wasWaiting) return
  const ours = record !== undefined && host.goals.get(record.sessionID) === record
  if (record && record.waitingSince !== undefined) delete record.waitingSince
  if (record && record.waitingSubagents !== undefined) delete record.waitingSubagents
  if (ours) void host.commit(record)
}

/** Claim the `evaluating` flag for a scope and return its owner token. */
export function startEvaluating(rt: Runtime): object {
  const owner = {}
  rt.evaluating = true
  rt.evaluatingOwner = owner
  return owner
}

/** Release `evaluating` only for the scope that still owns it; a superseded or invalidated owner is a no-op. */
export function finishEvaluating(rt: Runtime, owner: object): void {
  if (rt.evaluatingOwner === owner) {
    rt.evaluatingOwner = undefined
    rt.evaluating = false
  }
}

export function invalidate(host: PersistenceHost, rt: Runtime, keepPending = false): void {
  rt.epoch++
  rt.abort?.abort()
  rt.abort = undefined
  const wasEvaluating = rt.evaluating
  rt.evaluating = false
  rt.evaluatingOwner = undefined
  if (!keepPending) {
    // A user prompt or a newer execution owns this turn: its own evaluate() will stamp a fresh marker.
    // Shutdown/interrupt keep the breadcrumb so restore() can resume the interrupted step.
    const record = host.goals.get(rt.sessionID)
    if (record?.pendingEvaluation) {
      delete record.pendingEvaluation
      void host.commit(record)
    }
  }
  // An injected wake bumps the epoch and clears the turn timer, but a pending verdict re-land must survive:
  // the judge child's completion can land after a wake superseded the verdict, and erasing its timer is what
  // stranded the goal with `verdict` still on the record and nothing dispatched.
  if (rt.verdictRecovery !== undefined) {
    if (rt.verdictRecovery.epoch === rt.epoch - 1) rt.verdictRecovery.epoch = rt.epoch
    else {
      host.deps.clock.clearTimeout(rt.verdictRecovery.timer)
      rt.verdictRecovery = undefined
    }
  }
  if (rt.timer !== undefined) host.deps.clock.clearTimeout(rt.timer)
  rt.timer = undefined
  if (wasEvaluating) {
    // The in-flight evaluate() will epoch-guard into a silent early return; without this emit the TUI
    // keeps painting "checking" until the stale re-pull. emit() no-ops when the record is no longer ours.
    const record = host.goals.get(rt.sessionID)
    if (record) host.emit(record)
  }
}

export function schedule(host: PersistenceHost, rt: Runtime, ms: number, callback: () => void): void {
  if (rt.timer !== undefined) host.deps.clock.clearTimeout(rt.timer)
  rt.timer = host.deps.clock.setTimeout(() => {
    rt.timer = undefined
    if (!host.isDisposed()) callback()
  }, ms)
}

/** Verdict re-land timer, carried across injected wakes instead of being cancelled with the turn timer. */
export function scheduleVerdictRecovery(host: PersistenceHost, rt: Runtime, ms: number, callback: () => void): void {
  if (rt.verdictRecovery !== undefined) host.deps.clock.clearTimeout(rt.verdictRecovery.timer)
  rt.verdictRecovery = {
    timer: host.deps.clock.setTimeout(() => {
      rt.verdictRecovery = undefined
      if (!host.isDisposed()) callback()
    }, ms),
    epoch: rt.epoch,
  }
}

export function stale(host: PersistenceHost, record: GoalRecord, rt: Runtime, epoch: number): boolean {
  return host.isDisposed() || rt.epoch !== epoch || host.goals.get(record.sessionID) !== record || record.status !== "active"
}

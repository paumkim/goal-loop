// Host session events: execution started/tool-called/succeeded/failed/interrupted, user prompt, and
// session deletion. Thin orchestration over the evaluation pipeline and the persistence primitives, kept
// as free functions over a host so the state machine's event surface is decoupled from the class.
import { classifyFailure, providerReason, readProviderSignal, type Classified } from "../../core/errors/index.ts"
import type { CommitPolicy, FailureInfo, GoalRecord, NoticeKind, NoticeLevel, PauseCause } from "../../core/foundation/types.ts"
import type { BackgroundWork } from "../ports.ts"
import type { ControllerDeps, InterruptReason, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the event handlers reach back into: the maps plus the persistence,
 * evaluation and transition callbacks each handler dispatches into.
 */
export interface EventsHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly running: Set<string>
  readonly directories: Map<string, string>
  readonly commitPolicies: Map<string, CommitPolicy>
  readonly directorySeq: Map<string, number>
  readonly explicitMoves: Set<string>
  readonly lastCommit: Map<string, string>
  // records
  live(sessionID: string): GoalRecord | undefined
  // persistence
  runtime(sessionID: string): Runtime
  invalidate(runtime: Runtime, keepPending?: boolean): void
  emit(record: GoalRecord): void
  commit(record: GoalRecord): Promise<void>
  notify(sessionID: string, kind: NoticeKind, level: NoticeLevel, title: string, body: string): void
  clearDeferred(runtime: Runtime, record?: GoalRecord): void
  // evaluation
  evaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number, ownerInFlight: boolean): Promise<void>
  defer(record: GoalRecord, runtime: Runtime, work: BackgroundWork, tools: number): void
  resolveBackgroundAndEvaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number): Promise<void>
  handleFailure(record: GoalRecord, runtime: Runtime, failure: Classified, providerDetail?: string): void
  // terminal transition that stays on the facade
  pause(record: GoalRecord, reason: string, cause: PauseCause): Promise<void>
}

export function onExecutionStarted(host: EventsHost, sessionID: string): void {
  host.running.add(sessionID)
  // Lazy-create the runtime when a goal exists: after a restart/plugin reload the runtime map is empty,
  // and every tool event before the first execution-end would otherwise be dropped.
  const runtime = host.goals.has(sessionID) ? host.runtime(sessionID) : host.runtimes.get(sessionID)
  if (!runtime) return
  runtime.heartbeating = true
  const wasQueued = runtime.awaitingExecution
  host.invalidate(runtime)
  runtime.toolCalls = 0
  runtime.awaitingExecution = false
  runtime.continuationTools = undefined
  runtime.dropStragglerSucceeded = false
  // A new turn is new evidence: a previous gate abstention's short re-read budget no longer applies.
  runtime.abstentionRetries = undefined
  if (wasQueued) {
    // The execution is in flight; the kickoff is no longer in the host's inbox. Emit so the pill
    // clears "queued" instead of holding it until an unrelated event flushes the mirror.
    const live = host.goals.get(sessionID)
    if (live) host.emit(live)
  }
  // The session is working again: flip `waiting` -> `active` now, not at the next execution boundary.
  syncWaitingPaint(host, sessionID)
}

export function onToolCalled(host: EventsHost, sessionID: string): void {
  // Same lazy-create as onExecutionStarted: a session with a live goal must never silently drop tool events.
  if (!host.goals.has(sessionID)) return
  const runtime = host.runtime(sessionID)
  runtime.toolCalls++
  // A tool call is a heartbeat too: even if the execution-started event was missed (restart/reconnect), the
  // pill flips back to `active` immediately. syncWaitingPaint dedupes a turn's many calls into one event.
  runtime.heartbeating = true
  syncWaitingPaint(host, sessionID)
}

/** A user prompt was admitted (not synthetic). Resumes a paused goal and re-arms idle check-ins. */
export async function onUserPrompt(host: EventsHost, sessionID: string): Promise<void> {
  const record = host.live(sessionID)
  if (!record) return
  const runtime = host.runtime(sessionID)
  host.invalidate(runtime)
  record.checkins = 0
  runtime.lastCheckinAt = undefined
  if (record.status === "paused") {
    // A message does not extend the turn cap, so resuming would re-pause after one turn. Stay paused;
    // the user must clear or set a new goal (a restart resets the turn counter).
    if (host.deps.config.maxTurns > 0 && record.turns >= host.deps.config.maxTurns) {
      host.clearDeferred(runtime, record)
      // One courtesy warning per freeze; later prompts in the same pause stay silent.
      if (!runtime.capFreezeNotified) {
        runtime.capFreezeNotified = true
        host.notify(sessionID, "paused", "warning", "Goal paused at turn cap", `${record.reason ?? "Reached the turn limit."} A message will not extend the cap; run /goal clear or set a new goal.`)
      }
      await host.commit(record)
      return
    }
    host.clearDeferred(runtime, record)
    record.status = "active"
    // Absence, not explicit undefined: the host rejects explicit-undefined keys in any RPC payload.
    delete record.reason
    delete record.pauseCause
    record.stall = 0
    record.retries = 0
    host.notify(sessionID, "resumed", "info", "Goal resumed", record.condition)
  } else {
    host.clearDeferred(runtime, record)
  }
  // Resume durability: a crash after this method returns must not restore the pre-resume state.
  await host.commit(record)
}

export async function onExecutionSucceeded(host: EventsHost, sessionID: string): Promise<void> {
  host.running.delete(sessionID)
  const record = host.goals.get(sessionID)
  if (!record || record.status !== "active") {
    // The evaluator judges the goal-owning parent, never a descendant. A subagent's completion only ends
    // its own execution; the harness injects its report back into the parent, which wakes the parent's turn
    // and lets its evaluation read the parent's work plus the bundled Planner's distilled condition.
    return
  }
  const runtime = host.runtime(sessionID)
  // The main session went quiet: if a background deferral is still pending, the pill flips straight back
  // to `waiting` on this event. A succeeded means the execution ended even when it is a straggler that must
  // not be evaluated, so clear the heartbeat before the drop guard.
  runtime.heartbeating = false
  syncWaitingPaint(host, sessionID)
  const mark = runtime.continuationTools
  // A continuation's execution.started can be lost (restart/reconnect). If tool work was recorded after the
  // steer was dispatched, this succeeded belongs to the continuation's own turn, not to a straggler.
  const continuationWorked = runtime.awaitingExecution && mark !== undefined && runtime.toolCalls > mark
  if ((runtime.awaitingExecution && !continuationWorked) || runtime.dropStragglerSucceeded) {
    // Straggler duplicate of the previous turn or of a turn whose retry steer has not started yet.
    host.deps.log.info("goal evaluation straggler dropped", { sessionID, awaitingExecution: runtime.awaitingExecution, dropStragglerSucceeded: runtime.dropStragglerSucceeded })
    return
  }
  runtime.continuationTools = undefined
  // This success is consumed. A second `succeeded` for the same execution (distinct event id, so the
  // router's dedupe cannot catch it) must not bump the epoch again and supersede this turn.
  runtime.dropStragglerSucceeded = true
  const epoch = ++runtime.epoch
  // This direct bump bypasses invalidate(), so a pending verdict-recovery marker would fall one epoch
  // behind and the next wake's invalidate() would erase it, stranding a computed verdict.
  if (runtime.verdictRecovery?.epoch === epoch - 1) runtime.verdictRecovery.epoch = epoch
  const tools = continuationWorked && mark !== undefined ? runtime.toolCalls - mark : runtime.toolCalls
  runtime.toolCalls = 0
  await host.resolveBackgroundAndEvaluate(record, runtime, epoch, tools)
}

export function onExecutionFailed(host: EventsHost, sessionID: string, error: FailureInfo | undefined): void {
  host.running.delete(sessionID)
  const record = host.goals.get(sessionID)
  if (!record || record.status !== "active") return
  const runtime = host.runtime(sessionID)
  runtime.heartbeating = false
  host.invalidate(runtime)
  host.clearDeferred(runtime, record)
  runtime.toolCalls = 0
  runtime.dropStragglerSucceeded = true
  // Queued flips only when continueWith dispatches the retry steer, not during backoff while no continuation is in flight.
  host.handleFailure(record, runtime, classifyFailure(error), providerReason(readProviderSignal(error)))
}

export function onExecutionInterrupted(host: EventsHost, sessionID: string, reason: InterruptReason): void | Promise<void> {
  host.running.delete(sessionID)
  const record = host.goals.get(sessionID)
  if (!record || record.status !== "active") return
  const runtime = host.runtime(sessionID)
  runtime.heartbeating = false
  // A host 'shutdown' interrupt is the graceful-cancel twin of dispose(): keep the resume breadcrumb.
  host.invalidate(runtime, reason === "shutdown")
  host.clearDeferred(runtime, record)
  if (reason === "user") return host.pause(record, "Interrupted.", "user")
  if (reason === "inactivity") {
    runtime.dropStragglerSucceeded = true
    // Recovery is scheduled; queued flips only when continueWith dispatches the retry steer.
    return host.handleFailure(record, runtime, { kind: "transient", label: "inactivity timeout" })
  }
  // shutdown: the goal persists and is restored with no continuation dispatched; superseded: a newer execution owns the turn.
  if (reason !== "superseded") runtime.dropStragglerSucceeded = true
}

export function onSessionDeleted(host: EventsHost, sessionID: string): void {
  host.running.delete(sessionID)
  const runtime = host.runtimes.get(sessionID)
  if (runtime) host.invalidate(runtime)
  host.runtimes.delete(sessionID)
  // Finished goals are not kept in memory after a restart, so always drop the stored record.
  void host.deps.store.remove(sessionID)
  host.lastCommit.delete(sessionID)
  // A deleted session's location must not outlive it (a reused ID would otherwise inherit a stale directory).
  host.directories.delete(sessionID)
  host.commitPolicies.delete(sessionID)
  host.directorySeq.delete(sessionID)
  host.explicitMoves.delete(sessionID)
  if (host.goals.delete(sessionID)) host.deps.emitter.changed(sessionID, null)
}

/**
 * Push the `waiting` ⇄ `active` pill flip as an immediate `changed` event on session heartbeats. The
 * deferral itself is untouched — evaluation still waits for background work to drain — but the indicator
 * follows the main session. `waitingPaint` dedupes a turn's many tool calls into one event.
 */
export function syncWaitingPaint(host: EventsHost, sessionID: string): void {
  const record = host.goals.get(sessionID)
  if (!record || record.status !== "active") return
  const runtime = host.runtimes.get(sessionID)
  const deferred = runtime?.deferredSince !== undefined || record.waitingSince !== undefined
  const waiting = deferred && runtime?.heartbeating !== true
  if (runtime?.waitingPaint === waiting) return
  if (runtime) runtime.waitingPaint = waiting
  host.emit(record)
}

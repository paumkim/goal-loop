// Lifecycle: restart restore (adopt/prune/resume) and the background-drain sweep that re-runs a
// deferred evaluation once background work ends. Extracted from the state machine as free
// functions over a narrow host; `dispose()` and the drain coalescer stay on the facade because
// they own its disposal flags and in-flight sweep.
import { errorMessage, isNotFoundError } from "../../core/errors/index.ts"
import type { GoalRecord, UsageSnapshot } from "../../core/foundation/types.ts"
import { readLoggedTerminalGoalIDs } from "../../core/telemetry/learning-log.ts"
import { isArray } from "../../core/foundation/record.ts"
import type { BackgroundWork } from "../ports.ts"
import type { ControllerDeps, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the lifecycle routines reach back into: the maps, the journal
 * resolver and visible-records read restore needs, and the evaluation/dispatch callbacks the
 * drain sweep re-enters.
 */
export interface LifecycleHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly running: Set<string>
  isDisposed(): boolean
  runtime(sessionID: string): Runtime
  learningLogFile(directory: string | undefined): string | undefined
  liveRecordsVisibleHere(): Promise<GoalRecord[]>
  resumePendingEvaluations(): void
  evaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number, ownerInFlight: boolean): Promise<void>
  stale(record: GoalRecord, runtime: Runtime, epoch: number): boolean
  logStaleDrop(record: GoalRecord, runtime: Runtime, epoch: number, phase: string): void
  scheduleBusyRetry(record: GoalRecord, runtime: Runtime): void
  clearDeferred(runtime: Runtime, record?: GoalRecord): void
}

/**
 * Adopts one live record from storage into memory, resetting turn count and spend baseline. The record's
 * `startedAt` is kept: it is the goal's original arm stamp and the TUI pill's time-tracking anchor.
 * Returns true when the record was adopted. Used by the bulk restore only.
 */
export async function adoptRestored(host: LifecycleHost, record: GoalRecord): Promise<boolean> {
  if (host.goals.has(record.sessionID)) return true
  let usage: UsageSnapshot | undefined
  let notFound = false
  try {
    usage = await host.deps.session.usage(record.sessionID)
  } catch (error) {
    if (isNotFoundError(error)) notFound = true
    else host.deps.log.warn("restore kept goal after transient usage failure", { sessionID: record.sessionID, error: errorMessage(error) })
  }
  if (notFound) {
    // Definitive not-found only: the session no longer exists, drop the stale goal.
    void host.deps.store.remove(record.sessionID)
    return false
  }
  // A legacy record missing `history` would throw on the first `record.history.push(...)` in evaluate().
  // Normalize on adoption instead.
  if (!isArray(record.history)) record.history = []
  // A live goal that has already been evaluated owns its turn counter. Preserve the counter whenever an
  // active goal has verdict history; only a genuinely fresh goal keeps the Claude-Code-parity reset.
  const evaluated = isArray(record.history) && record.history.length > 0
  const resuming = record.status === "active" && (record.pendingEvaluation !== undefined || evaluated)
  Object.assign(record, {
    ...(resuming ? {} : { turns: 0, stall: 0, retries: 0, checkins: 0 }),
    // A failed adopt-time read keeps the proved stored baseline; a record armed with no proved
    // baseline stays absent until evaluation seeds it — never zero-filled here.
    ...(usage ? { baseline: usage } : {}),
  })
  host.goals.set(record.sessionID, record)
  // Create the runtime up front so tool events that arrive before the first execution-end are counted.
  const runtime = host.runtime(record.sessionID)
  // Revive the persisted deferral so a restart/plugin reload mid-wait paints `waiting` again.
  if (record.waitingSince !== undefined) {
    runtime.deferredSince = record.waitingSince
    // Seed the dedupe cache so the first post-reload heartbeat pushes the flip to `active` immediately.
    runtime.waitingPaint = true
  }
  // Adoption normalizes in memory only; no commit here. Writing the stored record on a read/adopt path is
  // what zeroed turns/baseline for other processes sharing the storage.
  return true
}

/**
 * Restores live goals after a restart, resetting turn count and spend baseline (Claude Code parity). The
 * goal's original `startedAt` is kept so the elapsed timer tracks from first arm across restores.
 * Adopt-only by design: a restore never asks the host to compact.
 */
export async function restore(host: LifecycleHost, options: { readonly resume?: boolean } = {}): Promise<number> {
  // Restore-time hygiene: prune terminal records past the explicit age/count cap before adopting live ones,
  // and delete any terminal record whose outcome is confirmed in the learning journal.
  const journals = new Map<string, ReadonlySet<string>>()
  const loggedTerminalIDsFor = (directory: string): ReadonlySet<string> | undefined => {
    const file = host.learningLogFile(directory)
    if (!file) return undefined
    let ids = journals.get(file)
    if (!ids) {
      ids = readLoggedTerminalGoalIDs(file, (error) => host.deps.log.warn("learning journal terminal-outcome read failed", { directory, error: errorMessage(error) }))
      journals.set(file, ids)
    }
    return ids
  }
  const prune = await host.deps.store.pruneAllDirectories(host.deps.clock.now(), loggedTerminalIDsFor).catch((error) => {
    host.deps.log.warn("terminal goal record prune failed", { error: errorMessage(error) })
    return undefined
  })
  if (prune && prune.scanned > 0)
    host.deps.log.info("terminal goal records at plugin storage", {
      scanned: prune.scanned,
      pruned: prune.pruned,
      kept: prune.scanned - prune.pruned,
      droppedAged: prune.droppedAged,
      droppedBeyondCap: prune.droppedBeyondCap,
      droppedLogged: prune.droppedLogged,
      unstampedKept: prune.unstampedKept,
      ...(prune.readOnly ? { readOnly: true } : {}),
      directories: prune.directories,
    })
  const records = await host.liveRecordsVisibleHere()
  await Promise.all(records.map((record) => adoptRestored(host, record)))
  if (host.goals.size) host.deps.log.info("restored goals", { count: host.goals.size })
  // Probe servers adopt live records read-only; they must never start real evaluations from a marker.
  if (options.resume !== false) host.resumePendingEvaluations()
  return host.goals.size
}

export async function sweepDeferred(host: LifecycleHost): Promise<void> {
  for (const [sessionID, runtime] of host.runtimes) {
    if (host.isDisposed()) return
    if (runtime.deferredSince === undefined) continue
    if (runtime.evaluating || host.running.has(sessionID)) continue
    const record = host.goals.get(sessionID)
    if (!record || record.status !== "active") continue
    const epoch = ++runtime.epoch
    const work = await host.deps.background.busy(sessionID).catch((error): BackgroundWork | undefined => {
      host.deps.log.warn("goal busy check failed; will retry", { sessionID, error: errorMessage(error) })
      return undefined
    })
    if (host.stale(record, runtime, epoch)) {
      host.logStaleDrop(record, runtime, epoch, "background drain busy check")
      continue
    }
    if (!work) {
      host.scheduleBusyRetry(record, runtime)
      continue
    }
    runtime.busyRetries = undefined
    if (work.subagents + work.shells > 0) continue
    const carried = runtime.carriedToolCalls
    runtime.carriedToolCalls = 0
    host.clearDeferred(runtime, record)
    try {
      await host.evaluate(record, runtime, epoch, carried, true)
    } catch (error) {
      host.deps.log.error("background drain evaluation failed", { error: errorMessage(error) })
    }
  }
}


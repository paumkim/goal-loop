// Transitions: the terminal/pause settles and the continuation steer — `continueWith`,
// `settleTerminal`, `pause`, `finish` (with its storage prune and final-spend snapshot) and the
// in-memory terminal-retention bound. Extracted from the state machine as free functions over a
// narrow host; the facade methods delegate here so every prototype entry point stays stable.
import { errorMessage } from "../../core/errors/index.ts"
import { diffUsage, formatDuration, outcomeStory, truncate } from "../../core/ui/format.ts"
import * as Prompt from "../../core/prompts.ts"
import {
  isLive,
  MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES,
  type GoalRecord,
  type GoalSnapshot,
  type GoalStatus,
  type NoticeKind,
  type NoticeLevel,
  type PauseCause,
  type UsageSnapshot,
} from "../../core/foundation/types.ts"
import { CONTINUE_RETRY_MS } from "./loop.ts"
import type { ControllerDeps, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the transitions reach back into: the maps and pending-write
 * sets `finish` settles through, the persistence primitives, and the snapshot/notify publishes.
 */
export interface TransitionsHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly lastCommit: Map<string, string>
  readonly pendingFinalReports: Map<string, { status: string; reason: string; iterations?: number }>
  readonly pendingUsage: Set<Promise<void>>
  readonly pendingPrunes: Set<Promise<void>>
  runtime(sessionID: string): Runtime
  invalidate(runtime: Runtime, keepPending?: boolean): void
  clearDeferred(runtime: Runtime, record?: GoalRecord): void
  commit(record: GoalRecord): Promise<void>
  emit(record: GoalRecord): void
  notify(sessionID: string, kind: NoticeKind, level: NoticeLevel, title: string, body: string): void
  snapshot(sessionID: string, spend?: UsageSnapshot, contextSize?: number, contextLimit?: number): GoalSnapshot | null
  schedule(runtime: Runtime, ms: number, callback: () => void): void
  writeLearningGoalTerminal(record: GoalRecord): void
}

export async function continueWith(host: TransitionsHost, record: GoalRecord, input: { text: string; description: string; turn: number }) {
  const runtime = host.runtime(record.sessionID)
  // No steer of any kind may land in the parent while the arm-time planner owns the window.
  if (runtime.planning === true) return
  // Every completion event after this dispatch belongs to the execution the steer starts; a succeeded delivered
  // before its started is a straggler from the previous turn. Marked before the dispatch (not after) so a user
  // turn started during the dispatch wins the flag via onExecutionStarted and its succeeded is evaluated.
  runtime.awaitingExecution = true
  runtime.continuationTools = runtime.toolCalls
  runtime.dropStragglerSucceeded = false
  if (host.goals.get(record.sessionID) === record) host.emit(record)
  try {
    await host.deps.session.synthetic({
      sessionID: record.sessionID,
      text: input.text,
      description: input.description,
      metadata: { source: Prompt.MARKER, goal: record.id, turn: input.turn },
      delivery: "steer",
      // Explicit `resume: true`: the kickoff must wake the session. Omitting it left the arm's fate to the
      // host default, and the goal could park with the pill reading "active" — indistinguishable from stuck.
      resume: true,
    })
    // The owed steer is admitted; no restart recovery is needed for this turn any more.
    if (record.pendingEvaluation?.phase === "continue") {
      delete record.pendingEvaluation
      void host.commit(record)
    }
  } catch (error) {
    // A synthetic steer that fails to land must not stop the goal: drop the queued/dispatched flag and retry.
    // onUserPrompt/clear/isDisposed all call invalidate(runtime), which clears runtime.timer.
    runtime.awaitingExecution = false
    runtime.continuationTools = undefined
    if (host.goals.get(record.sessionID) === record) host.emit(record)
    if (host.goals.get(record.sessionID) === record && record.status === "active") {
      host.notify(record.sessionID, "retry", "warning", "Goal still active", `Could not continue (${truncate(errorMessage(error), 160)}); retrying in ${formatDuration(CONTINUE_RETRY_MS)}.`)
      host.schedule(runtime, CONTINUE_RETRY_MS, () => {
        if (host.goals.get(record.sessionID) !== record || record.status !== "active") return
        void continueWith(host, record, input).catch((e) => host.deps.log.error("continuation retry failed", { error: errorMessage(e) }))
      })
    }
  }
}

/**
 * One terminal settle for every terminal path: persist the status, then announce it with a single outcome
 * story. `reason` is stored on the record and echoed in the notice body (falling back to the condition).
 */
export function settleTerminal(
host: TransitionsHost,
  record: GoalRecord,
  status: Exclude<GoalStatus, "active" | "paused">,
  input: { kind: NoticeKind; level: NoticeLevel; title: string; reason?: string; iterations?: number },
): Promise<void> {
  const saved = finish(host, record, status, input.reason)
  // Arm the single post-verdict final report. The host folds the judge child's completion into the owner's
  // inbox and wakes it; without a directive that wake spends a turn acknowledging the verdict.
  host.pendingFinalReports.set(record.sessionID, {
    status,
    reason: input.reason || record.condition,
    ...(input.iterations !== undefined ? { iterations: input.iterations } : {}),
  })
  const story = outcomeStory({
    turns: record.turns,
    elapsedMs: (record.endedAt ?? host.deps.clock.now()) - record.startedAt,
    ...(input.iterations !== undefined ? { iterations: input.iterations } : {}),
  })
  host.notify(record.sessionID, input.kind, input.level, input.title, `${story} · ${input.reason || record.condition}`)
  return saved
}

/**
 * Persists the paused record before returning; the returned promise resolves once the durable write lands.
 */
export function pause(host: TransitionsHost, record: GoalRecord, reason: string, cause: PauseCause): Promise<void> {
  const runtime = host.runtime(record.sessionID)
  host.invalidate(runtime)
  host.clearDeferred(runtime, record)
  record.status = "paused"
  record.reason = reason
  record.pauseCause = cause
  const saved = host.commit(record)
  const atCap = host.deps.config.maxTurns > 0 && record.turns >= host.deps.config.maxTurns
  host.notify(
    record.sessionID,
    "paused",
    "warning",
    "Goal paused",
    atCap
      ? `${reason} It stays paused at the turn cap until you /goal clear or set a new goal; a message will not extend the cap.`
      : `${reason} Send a message to resume, or /goal clear.`,
  )
  return saved
}

/**
 * Persists the terminal status before returning; the returned promise resolves once the durable write lands.
 */
export function finish(host: TransitionsHost, record: GoalRecord, status: Exclude<GoalStatus, "active" | "paused">, reason?: string): Promise<void> {
  // Absence, not explicit undefined: the host rejects explicit-undefined keys in any RPC payload.
  delete record.pauseCause
  const runtime = host.runtimes.get(record.sessionID)
  if (runtime) {
    host.invalidate(runtime)
    host.clearDeferred(runtime, record)
  }
  record.status = status
  if (reason) record.reason = reason
  record.endedAt = host.deps.clock.now()
  host.writeLearningGoalTerminal(record)
  // Bound the in-memory map before committing: the just-finished record is the newest, so it is never evicted here.
  evictTerminalGoalsBeyondRetention(host)
  const saved = host.commit(record)
  // Opportunistic storage hygiene: once the just-finished record is durable, prune terminal records across
  // every directory at plugin storage under the same per-directory age/count caps the restore path applies.
  // Fire-and-forget: the finish path never waits on the prune (the returned promise is exactly `saved`).
  const prune = saved.then(() => host.deps.store.pruneAllDirectories(host.deps.clock.now()))
  const settle = prune.then((report) => {
    if (report.scanned > 0)
      host.deps.log.info("terminal goal records at plugin storage", {
        scanned: report.scanned,
        pruned: report.pruned,
        kept: report.scanned - report.pruned,
        droppedAged: report.droppedAged,
        droppedBeyondCap: report.droppedBeyondCap,
        droppedLogged: report.droppedLogged,
        unstampedKept: report.unstampedKept,
        ...(report.readOnly ? { readOnly: true } : {}),
        directories: report.directories,
      })
  }).catch((error) => host.deps.log.warn("terminal goal record prune failed", { sessionID: record.sessionID, error: errorMessage(error) }))
  host.pendingPrunes.add(settle)
  void settle.finally(() => host.pendingPrunes.delete(settle))
  const usageSnapshot = host.deps.session
    .usage(record.sessionID)
    .then((usage) => {
      if (host.goals.get(record.sessionID) !== record) return
      if (!usage) {
        host.deps.log.warn("final spend snapshot unavailable", { sessionID: record.sessionID })
        return
      }
      record.final = usage
      // Route the final snapshot through commit so the no-op cache mirrors the stored record exactly.
      void host.commit(record)
      // The commit-path `changed` event carries no spend (a usage() call per event is not affordable on the
      // hot path), and terminal goals are never re-pulled by the TUI's stale-chrome guard. Emit one more
      // snapshot with the settled spend so an open card/dialog shows the final figure immediately.
      const figures = host.runtimes.get(record.sessionID)?.figures
      host.deps.emitter.changed(
        record.sessionID,
        host.snapshot(record.sessionID, record.baseline ? diffUsage(usage, record.baseline) : undefined, figures?.contextSize, figures?.contextLimit),
      )
    })
    .catch((error) => host.deps.log.warn("final spend snapshot failed", { sessionID: record.sessionID, error: errorMessage(error) }))
    .finally(() => host.pendingUsage.delete(usageSnapshot))
  host.pendingUsage.add(usageSnapshot)
  return saved
}

/**
 * Bounds the in-memory map for very long plugin-lifetimes: once more than
 * {@link MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES} terminal records accumulate, the oldest (by `endedAt`,
 * falling back to `startedAt`) are dropped from `goals`. Live records are never dropped, whatever the cap.
 */
export function evictTerminalGoalsBeyondRetention(host: TransitionsHost): void {
  const terminals: Array<{ sessionID: string; at: number }> = []
  for (const record of host.goals.values()) {
    if (isLive(record.status)) continue
    const at = typeof record.endedAt === "number" && Number.isFinite(record.endedAt)
      ? record.endedAt
      : typeof record.startedAt === "number" && Number.isFinite(record.startedAt)
        ? record.startedAt
        : 0
    terminals.push({ sessionID: record.sessionID, at })
  }
  if (terminals.length <= MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES) return
  terminals.sort((a, b) => a.at - b.at)
  const victims = terminals.slice(0, terminals.length - MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES)
  for (const { sessionID } of victims) {
    host.goals.delete(sessionID)
    host.lastCommit.delete(sessionID)
  }
}


// Session location: reconciling a session's directory from host events so a goal follows its
// session across moves. Extracted from the state machine as free functions over a narrow host.
import { errorMessage } from "../../core/errors/index.ts"
import type { CommitPolicy, GoalRecord } from "../../core/foundation/types.ts"
import { sameDirectory } from "../store.ts"
import type { ControllerDeps, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the location reconciliation reaches back into: the location maps
 * plus the directory/commit/emit callbacks a real move drives.
 */
export interface SessionLocationHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly directories: Map<string, string>
  readonly commitPolicies: Map<string, CommitPolicy>
  readonly directorySeq: Map<string, number>
  readonly explicitMoves: Set<string>
  directoryFor(sessionID: string): string
  commit(record: GoalRecord): Promise<void>
  emit(record: GoalRecord): void
}

/**
 * Reconcile a session's directory from a host event. Idempotent: an event reporting the directory we already
 * have changes nothing — no write, no snapshot, no log. On a real change the goal (live or terminal) travels
 * with the session: the persisted record's `directory` is updated, the verify cache is dropped (a new
 * checkout has a new HEAD), and one `changed` snapshot carries the new location.
 */
export function noteSessionDirectory(host: SessionLocationHost, sessionID: string, directory: string, reason: "event" | "move" = "event", seq?: number): void {
  if (!directory) return
  const lastSeq = host.directorySeq.get(sessionID)
  // Stale by host ordering: a replay or a late event must not drag the goal back to the old checkout.
  if (seq !== undefined && lastSeq !== undefined && seq <= lastSeq) return
  // Without a sequence to compare, an explicit move is authoritative over later generic reports.
  if (seq === undefined && reason === "event" && host.explicitMoves.has(sessionID)) return
  const from = host.directoryFor(sessionID)
  if (sameDirectory(from, directory)) {
    if (seq !== undefined) host.directorySeq.set(sessionID, seq)
    if (reason === "move") host.explicitMoves.add(sessionID)
    return
  }
  if (seq !== undefined) host.directorySeq.set(sessionID, seq)
  if (reason === "move") host.explicitMoves.add(sessionID)
  host.directories.set(sessionID, directory)
  if (host.deps.commitFor) host.commitPolicies.set(sessionID, host.deps.commitFor(directory))
  const runtime = host.runtimes.get(sessionID)
  if (runtime) {
    // Drop cached verification results and invalidate any evaluation in flight: its HEAD/commit-rule evidence
    // belongs to the old checkout and must not land after the move. Abort it and publish the off state now;
    // the persisted pendingEvaluation stays for restart recovery.
    runtime.verifyCache = undefined
    if (runtime.evaluating) {
      runtime.abort?.abort()
      runtime.abort = undefined
      runtime.evaluating = false
      runtime.evaluatingOwner = undefined
      const live = host.goals.get(sessionID)
      if (live) host.emit(live)
    }
    runtime.epoch++
  }
  const record = host.goals.get(sessionID)
  if (record) {
    record.directory = directory
    void host.commit(record).catch((error) => host.deps.log.warn("goal move record write failed", { sessionID, error: errorMessage(error) }))
  }
  host.deps.log.info(
    reason === "move" ? "goal followed session to a new directory" : "goal directory reconciled from session event",
    { sessionID, from, to: directory, ...(seq !== undefined ? { seq } : {}), ...(record ? { status: record.status } : {}) },
  )
}

/** The explicit `session.moved` path; the generic event reconciliation covers hosts that report moves otherwise. */
export function onSessionMoved(host: SessionLocationHost, sessionID: string, directory: string, seq?: number): void {
  noteSessionDirectory(host, sessionID, directory, "move", seq)
}


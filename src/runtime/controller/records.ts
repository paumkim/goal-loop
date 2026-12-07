// Read side of the controller: record lookups, snapshot assembly and the best-effort telemetry reads.
// Extracted from the state machine as free functions over a narrow host that exposes the maps they need.
import { diffUsage } from "../../core/ui/format.ts"
import {
  isLive,
  type CommitPolicy,
  type GoalRecord,
  type GoalSnapshot,
  type UsageSnapshot,
} from "../../core/foundation/types.ts"
import { sameDirectory } from "../store.ts"
import { stripUndefined } from "../../core/coordinator/wire.ts"
import { errorMessage } from "../../core/errors/index.ts"
import type { ControllerDeps, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the read helpers reach back into: the per-instance maps/sets plus the
 * dependency bundle. No callbacks, so a foreign instance can read through the same routines.
 */
export interface RecordsHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly directories: Map<string, string>
  readonly running: Set<string>
  readonly commitPolicies: Map<string, CommitPolicy>
  readonly pendingFinalReports: Map<string, { status: string; reason: string; iterations?: number }>
}

/** The directory the host last reported for `sessionID`, falling back to the goal record then the setup directory. */
export function directoryFor(host: RecordsHost, sessionID: string): string {
  return host.directories.get(sessionID) ?? host.goals.get(sessionID)?.directory ?? host.deps.directory
}

/** The commit rule currently in force for a session — re-resolved when the session moves checkout. */
export function commitForSession(host: RecordsHost, sessionID: string): CommitPolicy {
  return host.commitPolicies.get(sessionID) ?? host.deps.commit
}

export function get(host: RecordsHost, sessionID: string): GoalRecord | undefined {
  return host.goals.get(sessionID)
}

/** The active or paused goal, if any. */
export function live(host: RecordsHost, sessionID: string): GoalRecord | undefined {
  const record = host.goals.get(sessionID)
  return record && isLive(record.status) ? record : undefined
}

/**
 * Whether this session ever armed a goal, live or terminal. The durable read is needed after a restart.
 * A failed load folds to false: the only caller (report dedupe in host-hooks) fails open on false —
 * a parent with no proved goal keeps the child's report, which is the safe side — and the failure
 * still leaves its trace (store onError + bestEffort's debug line), so false here is a guess with
 * an audit trail, never a silent one. Gates that cannot guess (peek) propagate instead.
 */
export async function hasRecord(host: RecordsHost, sessionID: string): Promise<boolean> {
  if (host.goals.has(sessionID)) return true
  return (await bestEffort(host, host.deps.store.load(sessionID), "goal load", { sessionID })) !== undefined
}

/** True when this process adopted/created a terminal record for the session. */
export function hasTerminalRecord(host: RecordsHost, sessionID: string): boolean {
  const record = host.goals.get(sessionID)
  return record !== undefined && !isLive(record.status)
}

export function activeCondition(host: RecordsHost, sessionID: string): string | undefined {
  const record = host.goals.get(sessionID)
  return record?.status === "active" ? record.condition : undefined
}

/** Builds a snapshot from a record the caller already holds. Freshness is the record's; runtime may be undefined. */
export function snapshotRecord(
  host: RecordsHost,
  record: GoalRecord,
  runtime: Runtime | undefined,
  spend?: UsageSnapshot,
  contextSize?: number,
  contextLimit?: number,
): GoalSnapshot {
  // Every outgoing snapshot must be strict JSON: the host rejects an explicit-undefined key ANYWHERE in
  // the payload with a SchemaError. `= undefined` writes elsewhere in the state machine are cleaned at
  // their sites (delete, never assign); this deep pass is the single choke point that makes no future
  // un-cleaned write visible to the host again.
  return stripUndefined({
    ...structuredClone(record),
    elapsedMs: (record.endedAt ?? host.deps.clock.now()) - record.startedAt,
    evaluating: runtime?.evaluating ?? false,
    // Runtime truth wins when present (fresh); the persisted `waitingSince` covers restored waits whose
    // runtime was rebuilt empty by a restart/plugin reload.
    waiting: runtime?.heartbeating !== true && (runtime?.deferredSince !== undefined || record.waitingSince !== undefined),
    // Arm→execution transition visibility: true from the moment the kickoff steer is dispatched until the
    // host reports the execution started. Only meaningful on a live record; terminal/paused records say false.
    queued: record.status === "active" ? (runtime?.awaitingExecution ?? false) : false,
    ...(spend ? { spend } : {}),
    ...(contextSize !== undefined && Number.isFinite(contextSize) && contextSize >= 0 ? { contextSize } : {}),
    ...(contextLimit !== undefined && Number.isFinite(contextLimit) && contextLimit > 0 ? { contextLimit } : {}),
  }) as GoalSnapshot
}

/**
 * Best-effort dependency read: a failure is logged once at debug level and the caller's undefined
 * fallback is kept, so optional telemetry never breaks the goal path that asked for it.
 */
export async function bestEffort<T>(
  host: RecordsHost,
  read: Promise<T>,
  scope: string,
  extra: Record<string, unknown> = {},
): Promise<T | undefined> {
  return read.catch((error) => {
    host.deps.log.debug?.(`best-effort ${scope} read failed`, { ...extra, error: errorMessage(error) })
    return undefined
  })
}

export function snapshot(
  host: RecordsHost,
  sessionID: string,
  spend?: UsageSnapshot,
  contextSize?: number,
  contextLimit?: number,
): GoalSnapshot | null {
  const record = host.goals.get(sessionID)
  if (!record) return null
  return snapshotRecord(host, record, host.runtimes.get(sessionID), spend, contextSize, contextLimit)
}

/**
 * Read-only peek: serves a snapshot without adopting anything. A record in memory is served with its
 * runtime truth; otherwise storage is read fresh and the stored record is served as-is.
 */
export async function peekSnapshot(
  host: RecordsHost,
  sessionID: string,
  spend?: UsageSnapshot,
  contextSize?: number,
  contextLimit?: number,
): Promise<GoalSnapshot | null> {
  const inMemory = host.goals.get(sessionID)
  if (inMemory) return snapshotRecord(host, inMemory, host.runtimes.get(sessionID), spend, contextSize, contextLimit)
  // No bestEffort fold: a failed load is unknown, not a proved absence. Answering null here made
  // the RPC layer report "no goal" for a transient failure, and the TUI intake evicted the live
  // entry on it. The rejection propagates; the RPC handler warns and rejects to the client, whose
  // stale guard keeps the cached snapshot and retries.
  const stored = await host.deps.store.load(sessionID)
  if (!stored) return null
  if (!sameDirectory(stored.directory, directoryFor(host, sessionID))) return null
  return snapshotRecord(host, stored, undefined, spend, contextSize, contextLimit)
}

/**
 * Live records this instance owns: its setup directory plus sessions the host has since moved.
 * A failed scan propagates (unknown, not a proved-empty store): restore's caller catches and
 * logs at setup, and peekList's RPC caller rejects to the TUI stale flag — neither may read
 * the failure as "no goals anywhere".
 */
export async function liveRecordsVisibleHere(host: RecordsHost): Promise<GoalRecord[]> {
  const all = await host.deps.store.loadLiveAll()
  return all.filter((record) => {
    if (sameDirectory(record.directory, host.deps.directory)) return true
    const current = host.directories.get(record.sessionID)
    return current !== undefined && sameDirectory(record.directory, current)
  })
}

/**
 * Read-only list: stored live records merged with in-memory ones (the in-memory copy wins for the same
 * sessionID — this instance's copy is newer than the stored one). Never adopts, never writes.
 */
export async function peekList(host: RecordsHost): Promise<GoalSnapshot[]> {
  const stored = await liveRecordsVisibleHere(host)
  const merged = new Map<string, GoalRecord>()
  for (const record of stored) merged.set(record.sessionID, host.goals.get(record.sessionID) ?? record)
  for (const record of host.goals.values()) if (isLive(record.status) && !merged.has(record.sessionID)) merged.set(record.sessionID, record)
  return [...merged.values()].map((record) => snapshotRecord(host, record, host.runtimes.get(record.sessionID)))
}

export function list(host: RecordsHost): GoalSnapshot[] {
  return [...host.goals.keys()].map((id) => snapshot(host, id)).filter((s): s is GoalSnapshot => s !== null)
}

/** True while a turn is executing for the session. Used to defer mid-work compaction. */
export function isExecuting(host: RecordsHost, sessionID: string): boolean {
  return host.running.has(sessionID)
}

/**
 * True while subagent/shell sessions are still active for the goal owner, or when the busy check itself fails.
 * A failed check counts as active so an incomplete request can never be judged on a guess (fail closed).
 */
export async function isActive(host: RecordsHost, sessionID: string): Promise<boolean> {
  const work = await bestEffort(host, host.deps.background.busy(sessionID), "busy check", { sessionID })
  return work === undefined || work.subagents + work.shells > 0
}

/**
 * True while the goal-owning session itself still owns the window: a turn is executing, or a continuation
 * steer has been dispatched but its execution has not started yet. Kept as a state query.
 */
export function ownerActive(host: RecordsHost, sessionID: string): boolean {
  const runtime = host.runtimes.get(sessionID)
  return host.running.has(sessionID) || (runtime?.awaitingExecution ?? false)
}

/**
 * Take the one-shot final-report directive for a session whose goal just ended. Returns undefined on a
 * second read, so the instruction reaches exactly one model generation — never a later user turn.
 */
export function consumeFinalReport(host: RecordsHost, sessionID: string): { status: string; reason: string; iterations?: number } | undefined {
  const value = host.pendingFinalReports.get(sessionID)
  if (value) host.pendingFinalReports.delete(sessionID)
  return value
}

export async function spend(host: RecordsHost, sessionID: string): Promise<UsageSnapshot | undefined> {
  // In-memory first; an unadopted session falls back to the stored record so the ledger still answers.
  const record = host.goals.get(sessionID) ?? await bestEffort(host, host.deps.store.load(sessionID), "goal load", { sessionID })
  if (!record) return undefined
  // No proved baseline (the arm-time read failed and none has seeded yet): spend is unknown,
  // never the cumulative reading itself. The spend field is simply omitted (telemetry contract).
  if (!record.baseline) return undefined
  if (record.final) return diffUsage(record.final, record.baseline)
  const usage = await bestEffort(host, host.deps.session.usage(sessionID), "usage", { sessionID })
  return usage && diffUsage(usage, record.baseline)
}

/**
 * Absolute estimated prompt tokens. Context estimates existed to confirm a boundary compaction landed;
 * with that API gone there is no estimator on this port, so no figure is available.
 */
export async function contextSize(host: RecordsHost, sessionID: string): Promise<number | undefined> {
  if (!host.goals.has(sessionID)) return undefined
  if (!host.deps.estimateContext) return undefined
  const size = await bestEffort(host, host.deps.estimateContext(sessionID), "context estimate", { sessionID })
  return size !== undefined && Number.isFinite(size) && size >= 0 ? size : undefined
}

/**
 * The selected model's usable context window; undefined when unknown. Mirrors `contextSize`'s shape so
 * the RPC handler can resolve both figures together. Best-effort: a failed read never breaks the goal path.
 */
export async function contextLimit(host: RecordsHost, sessionID: string): Promise<number | undefined> {
  if (!host.goals.has(sessionID)) return undefined
  if (!host.deps.contextLimit) return undefined
  const limit = await bestEffort(host, host.deps.contextLimit(sessionID), "model context limit", { sessionID })
  return limit !== undefined && Number.isFinite(limit) && limit > 0 ? limit : undefined
}

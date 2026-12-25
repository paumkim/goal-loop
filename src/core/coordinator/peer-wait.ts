/**
 * Peer-merge wait: is this session's submitted lease waiting on someone else's merge, and
 * does that peer still look alive?
 *
 * The wait is tracked by heartbeat, not a countdown. A peer whose activityAt stamp moved
 * past the moment it took the merge lock is demonstrably alive no matter how long the merge
 * runs, so the waiting session stays parked instead of being woken every minute to watch
 * someone else merge. A merge lock whose holder pid is dead, or whose recorded start is past
 * the coordinator's stale window with no heartbeat since, reads stalled: the wait stops
 * parking and the agent gets a turn to recover it.
 *
 * Read-only: it never takes the merge lock and never writes coordinator state.
 */
import { fifoHead, isSessionId, readCoordinatorState, type CoordinatorState } from "./coordinator-wait.ts"

/**
 * Age with no heartbeat advance after which a held merge reads stalled. Matches the
 * coordinator CLI's own reclaim window (STALE_SECONDS in packages/coordinator/bin).
 */
export const PEER_WAIT_STALE_MS = 60 * 60_000

/** One session's wait on a peer merge, or the absence of one. */
export interface PeerWait {
  /** This session's submitted lease, the one waiting for its merge turn. */
  readonly slug: string
  /** The lease the wait is really on: the merge-lock holder, or the FIFO head ahead of us. */
  readonly peer?: string
  /** The peer's last activityAt stamp (its heartbeat); undefined when it never stamped one. */
  readonly heartbeatAt?: string
  /** The peer looks dead or stuck: stop parking and let the waiting agent act. */
  readonly stalled: boolean
}

export interface PeerWaitOptions {
  readonly nowMs: number
  /** Override the stalled window; defaults to `PEER_WAIT_STALE_MS`. */
  readonly staleMs?: number
  /** Pid liveness probe; defaults to a real process check so tests stay hermetic. */
  readonly isPidAlive?: (pid: number) => boolean
}

export interface PeerWaitReadOptions extends PeerWaitOptions {
  /** Merge-lock/state read failures surface here; a missing state file stays silent. */
  readonly onError?: (error: unknown) => void
}

/** Holder fields the wait reasons about; the CLI writes one `key=value` line under the lock. */
interface MergeHolder {
  readonly slug?: string
  readonly pid?: number
  readonly started?: string
}

const stringField = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined)

/**
 * Parse the merge holder record. Current records are one `slug=… branch=… pid=… started=…`
 * line; the state mirror can also hand back the recorded lock object as JSON, so both shapes
 * are read and anything unrecognized simply leaves a field undefined (the wait then falls
 * back to the lock's other evidence instead of guessing).
 */
export function mergeHolderInfo(holder: string): MergeHolder {
  const trimmed = holder.trim()
  if (trimmed.startsWith("{")) {
    try {
      const value = JSON.parse(trimmed) as Record<string, unknown>
      return {
        slug: stringField(value.slug),
        pid: typeof value.pid === "number" && Number.isFinite(value.pid) ? value.pid : undefined,
        started: stringField(value.startedAt),
      }
    } catch {
      // Not JSON after all: fall through to the key=value form.
    }
  }
  const fields = new Map<string, string>()
  for (const token of trimmed.split(/\s+/)) {
    const eq = token.indexOf("=")
    if (eq > 0) fields.set(token.slice(0, eq), token.slice(eq + 1))
  }
  const pid = Number(fields.get("pid"))
  return {
    slug: stringField(fields.get("slug")),
    pid: Number.isInteger(pid) && pid > 0 ? pid : undefined,
    started: stringField(fields.get("started")),
  }
}

/** Real pid liveness; a pid owned by someone else (EPERM) is still alive. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: unknown })?.code === "EPERM"
  }
}

/** A lease's own heartbeat stamp, when the CLI wrote one. */
function activityAtOf(lease: unknown): string | undefined {
  return stringField((lease as { activityAt?: unknown } | undefined)?.activityAt)
}

/** A lease is this session's when its wake address, merge owner, or session-id agent names it. */
function leaseOwnedBy(lease: Record<string, unknown>, sessionID: string): boolean {
  if (lease.session === sessionID || lease.mergeOwner === sessionID) return true
  return isSessionId(lease.agent) && lease.agent === sessionID
}

/** The FIFO stamp the coordinator sorts by, so the earliest waiting lease is picked first. */
const turnStamp = (lease: Record<string, unknown>): string => {
  if (typeof lease.submittedAt === "string") return lease.submittedAt
  if (typeof lease.createdAt === "string") return lease.createdAt
  return ""
}

/** This session's submitted lease that will merge first, if any. */
function waitingLease(state: CoordinatorState, sessionID: string): { slug: string; lease: Record<string, unknown> } | undefined {
  const leases = state.leases
  if (leases === undefined) return undefined
  let best: { slug: string; lease: Record<string, unknown> } | undefined
  for (const [slug, lease] of Object.entries(leases)) {
    if (lease === null || typeof lease !== "object") continue
    const record = lease as unknown as Record<string, unknown>
    if (record.status !== "submitted") continue
    if (!leaseOwnedBy(record, sessionID)) continue
    if (best === undefined || turnStamp(record) < turnStamp(best.lease)) best = { slug, lease: record }
  }
  return best
}

/**
 * Decide this session's peer-merge wait from one coordinator state read. Returns undefined
 * when the session has no submitted lease: it is not waiting on anything.
 */
export function peerWaitForSession(state: CoordinatorState, sessionID: string, options: PeerWaitOptions): PeerWait | undefined {
  const waiting = waitingLease(state, sessionID)
  if (waiting === undefined) return undefined
  const { slug } = waiting
  const lock = state.mergeLock
  if (lock.kind === "unknown") return undefined
  if (lock.kind === "free") {
    // Our turn (or a peer ahead of us): the standby merge wake owns the turn. The work loop
    // still stays parked, so it cannot spend a turn on the same wait.
    const head = fifoHead(state)
    return { slug, ...(head !== undefined && head !== slug ? { peer: head } : {}), stalled: false }
  }
  const holder = mergeHolderInfo(lock.holder)
  const peerSlug = holder.slug !== slug ? holder.slug : undefined
  const peerLease = peerSlug === undefined ? waiting.lease : state.leases?.[peerSlug]
  const heartbeatAt = activityAtOf(peerLease)
  const heartbeatMs = heartbeatAt === undefined ? Number.NaN : Date.parse(heartbeatAt)
  const startedMs = holder.started === undefined ? Number.NaN : Date.parse(holder.started)
  const staleMs = options.staleMs ?? PEER_WAIT_STALE_MS
  const alive = holder.pid === undefined ? undefined : (options.isPidAlive ?? pidAlive)(holder.pid)
  // A heartbeat stamped after the lock was taken proves life even past the stale window; a
  // frozen one is exactly what the window is for.
  const stale = Number.isFinite(startedMs) && options.nowMs - startedMs > staleMs && !(Number.isFinite(heartbeatMs) && heartbeatMs > startedMs)
  const stalled = alive === false || stale
  return { slug, ...(peerSlug === undefined ? {} : { peer: peerSlug }), ...(heartbeatAt === undefined ? {} : { heartbeatAt }), stalled }
}

/** One coordinator state read plus the decision above: what a work-loop tick can call. */
export async function readPeerWait(statePath: string, sessionID: string, options: PeerWaitReadOptions): Promise<PeerWait | undefined> {
  const state = await readCoordinatorState(statePath, options.onError)
  if (state === undefined) return undefined
  return peerWaitForSession(state, sessionID, options)
}

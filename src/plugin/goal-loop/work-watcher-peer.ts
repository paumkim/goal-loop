/**
 * Peer-merge park for the work loop: keep an armed session quiet while its submitted lease
 * waits on someone else's merge.
 *
 * Split out of `work-watcher.ts` for the source-size ratchet. The decision itself lives in
 * `core/coordinator/peer-wait`; this only owns the tick-side effects (bounded read, clearing
 * the idle clock, logging a failed read).
 */
import type { PeerWait } from "../../core/coordinator/peer-wait.ts"
import { errorSignature } from "../../core/errors/index.ts"
import type { WatcherLog, WorkWatchState } from "./work-watcher-types.ts"

export interface PeerMergeParkInput {
  readonly sessionID: string
  /** Absent keeps the plain idle cadence (tests, probe mode, non-coordinator projects). */
  readonly peerWait?: (sessionID: string) => Promise<PeerWait | undefined>
  readonly current: (sessionID: string) => WorkWatchState | undefined
  readonly saveState: (sessionID: string, state: WorkWatchState) => Promise<void>
  readonly bounded: <T>(pending: Promise<T>) => Promise<T>
  readonly log: WatcherLog
}

/**
 * True while this session's submitted lease waits on a peer merge. The work loop then stays
 * parked: the idle clock is cleared, so the stripe paints the plain armed state instead of a
 * countdown, and no wake is owed when the wait ends. The heartbeat in the wait report (not a
 * timer) decides when the park lifts: a stalled holder stops parking so the agent gets one
 * turn to recover it, and the standby merge wake owns the actual merge turn either way.
 */
export async function parkedOnPeerMerge(input: PeerMergeParkInput): Promise<boolean> {
  const { sessionID, peerWait, current, saveState, bounded, log } = input
  if (peerWait === undefined) return false
  let wait: PeerWait | undefined
  try {
    wait = await bounded(peerWait(sessionID))
  } catch (error) {
    // A failed read changes nothing: keep the idle cadence rather than parking on unknown.
    log.warn("goal work-loop peer wait read failed", { sessionID, error: errorSignature(error) })
    return false
  }
  if (wait === undefined || wait.stalled) return false
  // Re-read after the await: stop()/re-arm may have replaced the arm while the read ran.
  const state = current(sessionID)
  if (!state) return true
  if (state.idleSince !== undefined) {
    state.idleSince = undefined
    void saveState(sessionID, state)
  }
  return true
}

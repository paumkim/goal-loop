/**
 * Work-loop watcher: the plugin-side idle gate for an armed `work` loop.
 *
 * The earlier host automation was removed because it fired every minute regardless of
 * activity and its idle gate depended on the agent knowing how long it had been idle —
 * knowledge it does not have. This watcher knows: `isIdle` is composed in setup.ts from the
 * controller's executing flag, the host's own busy/idle stamps, and the live background
 * tracker (running shells and subagents). After a session armed by `work` has been
 * *completely* idle for a full minute — no execution, no tool calls, no subagents — the
 * watcher wakes it exactly once:
 *   - a summary report was captured since the last wake (the cycle turn finished and
 *     reported): re-run the `work` trigger text (`workStartText`: legacy cleanup, cold
 *     reset, then the next cycle from the recap);
 *   - no report was captured: a retry wake (`workRetryText`) that runs the cycle in the
 *     still-carried context without resetting, so a lost/empty turn is retried instead of
 *     silently ending the loop.
 * `stop` disarms. State is in-memory per plugin instance: a plugin reload disarms armed
 * sessions until the user types `work` again (the same posture as the other in-memory
 * trackers; nothing here can fire into a session the user has not armed this load).
 */
import { isSessionId } from "../../core/coordinator/coordinator-wait.ts"
import type { WorkLoopSnapshot } from "../../core/foundation/types.ts"
import { workRetryText, workStartText } from "./work-directive.ts"

/** Continuous complete-idle time an armed session must reach before the watcher wakes it. */
export const WORK_IDLE_MS = 60_000
/** Watcher tick cadence in setup.ts; the wake itself is gated on `WORK_IDLE_MS`, not the tick. */
export const WORK_WATCHER_TICK_MS = 5_000
/**
 * Bound on one idle probe or wake send. The tick holds a re-entrancy guard across those awaits, so a
 * single host call that never resolves would otherwise wedge every later tick (and the loop) forever.
 */
export const WORK_PROBE_TIMEOUT_MS = 10_000

export interface WorkLoopWatcherDeps {
  /** False in probe mode: armed sessions never wake unattended from a probe server. */
  readonly enabled: boolean
  readonly now: () => number
  /** True only when the session has no execution, tool work, shell, or subagent in flight. */
  readonly isIdle: (sessionID: string) => Promise<boolean>
  readonly send: (sessionID: string, text: string) => Promise<void>
  /** Per-probe/send bound; defaults to `WORK_PROBE_TIMEOUT_MS`. Tests pass a small value. */
  readonly probeTimeoutMs?: number
  readonly log?: { warn: (message: string, fields?: Record<string, unknown>) => void }
}

export interface WorkLoopWatcher {
  /** Arm (or re-arm) a session: a fresh cycle is now owed a summary report. */
  arm: (sessionID: string) => void
  /** Disarm: no further wakes for this session until `work` is typed again. */
  stop: (sessionID: string) => void
  /** A summary report was just captured for this armed session (event pump, terminal turns). */
  noteReport: (sessionID: string) => void
  isArmed: (sessionID: string) => boolean
  /** Live armed state for the TUI idle timer; undefined when the session is not armed. */
  snapshot: (sessionID: string) => WorkLoopSnapshot | undefined
  tick: () => Promise<void>
}

interface WorkWatchState {
  /** A summary report has been captured since the last arm/wake. */
  reportSeen: boolean
  /** First tick at which the session was observed completely idle; undefined while active. */
  idleSince: number | undefined
}

export function createWorkLoopWatcher(deps: WorkLoopWatcherDeps): WorkLoopWatcher {
  const sessions = new Map<string, WorkWatchState>()
  let ticking = false
  const probeTimeoutMs = deps.probeTimeoutMs ?? WORK_PROBE_TIMEOUT_MS
  /** Race one host probe/send against the bound; a timeout rejects so the tick can move on and retry. */
  const bounded = async <T>(probe: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        probe,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${probeTimeoutMs}ms`)), probeTimeoutMs)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  const arm = (sessionID: string): void => {
    if (!isSessionId(sessionID)) return
    sessions.set(sessionID, { reportSeen: false, idleSince: undefined })
  }
  const tick = async (): Promise<void> => {
    if (!deps.enabled || ticking) return
    ticking = true
    try {
      const now = deps.now()
      for (const sessionID of [...sessions.keys()]) {
        let idle = false
        try {
          idle = await bounded(deps.isIdle(sessionID))
        } catch (error) {
          // A failed or hung activity check must never wake; retry next tick.
          deps.log?.warn("goal work-loop idle probe failed", { sessionID, error: String(error) })
          idle = false
        }
        // Re-read after the await: `stop` (or a re-`arm`) may have landed while we waited.
        const state = sessions.get(sessionID)
        if (!state) continue
        if (!idle) {
          state.idleSince = undefined
          continue
        }
        if (state.idleSince === undefined) state.idleSince = now
        if (now - state.idleSince < WORK_IDLE_MS) continue
        const text = state.reportSeen ? workStartText(sessionID) : workRetryText(sessionID)
        try {
          await bounded(deps.send(sessionID, text))
        } catch (error) {
          // Keep idleSince: the session is still owed this wake, next tick retries it.
          deps.log?.warn("goal work-loop wake failed", { sessionID, error: String(error) })
          continue
        }
        const after = sessions.get(sessionID)
        if (!after) continue
        after.reportSeen = false
        after.idleSince = undefined
      }
    } finally {
      ticking = false
    }
  }
  return {
    arm,
    stop: (sessionID) => {
      sessions.delete(sessionID)
    },
    noteReport: (sessionID) => {
      const state = sessions.get(sessionID)
      if (state) state.reportSeen = true
    },
    isArmed: (sessionID) => sessions.has(sessionID),
    snapshot: (sessionID) => {
      const state = sessions.get(sessionID)
      if (!state) return undefined
      return { armed: true, idleSinceMs: state.idleSince, reportSeen: state.reportSeen }
    },
    tick,
  }
}

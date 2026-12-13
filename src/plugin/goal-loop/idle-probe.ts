/**
 * The idle probe the work-loop watcher ticks with: composes the blocking signals
 * (controller executing flag, terminal-event-fed in-flight tracker, host busy stamp,
 * live background tracker) into one fail-closed idle answer. Split out of
 * `work-watcher.ts` so the watcher stays under the source-size ratchet; the blockers
 * map here is also what the TUI status snapshot shows.
 */
import type { BackgroundWork } from "../../runtime/ports.ts"

/** The idle probe `createSetupWorkWatcher` receives: a wake may land only when nothing is executing, in flight, host-busy or running in the background. */
export interface IdleProbeDeps {
  readonly executing: (sessionID: string) => boolean
  readonly executionInFlight: (sessionID: string) => boolean
  readonly lastExecutionEndedAt: (sessionID: string) => number | undefined
  /** Host-authoritative busy stamp; `endedAfterMs` discounts only a stamp this instance saw end. */
  readonly hostBusy: (sessionID: string, endedAfterMs: number | undefined) => Promise<boolean>
  readonly backgroundBusy: (sessionID: string) => Promise<BackgroundWork>
  readonly warn: (message: string, fields?: Record<string, unknown>) => void
}

/** Compose the blocking signals into one idle answer; the blockers map is also what the TUI status snapshot shows. */
export function createIdleProbe(deps: IdleProbeDeps) {
  // Logged once per change: an unchanged blocker must not spam a line per tick, and a stuck one must not stay silent.
  const blockers = new Map<string, string>()
  const note = (sessionID: string, blocker: string): void => {
    if (blockers.get(sessionID) === blocker) return
    blockers.set(sessionID, blocker)
    deps.warn("goal work-loop idle blocked", { sessionID, blocker })
  }
  const isIdle = async (sessionID: string): Promise<boolean> => {
    if (deps.executing(sessionID)) { note(sessionID, "executing"); return false }
    try {
      // Terminal-event-fed, unlike `executing` (dropped 400ms after the last delta): only the
      // execution's own terminal event clears it, so stream gaps and running tools still read busy.
      if (deps.executionInFlight(sessionID)) { note(sessionID, "execution-in-flight"); return false }
      // Never discount the host stamp by age alone (an old stamp is usually a live long turn); see hostSessionBusy.
      if (await deps.hostBusy(sessionID, deps.lastExecutionEndedAt(sessionID))) { note(sessionID, "host-busy"); return false }
      const work = await deps.backgroundBusy(sessionID)
      if (work.subagents + work.shells > 0) { note(sessionID, `background shells=${work.shells} subagents=${work.subagents}`); return false }
      blockers.delete(sessionID)
      return true
    } catch (error) {
      // Note it for the RPC snapshot, then rethrow: the watcher owns the fail-closed log line.
      note(sessionID, "probe-error")
      throw error
    }
  }
  return { isIdle, blockerOf: (sessionID: string) => blockers.get(sessionID), forget: (sessionID: string) => void blockers.delete(sessionID) }
}

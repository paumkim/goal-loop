/**
 * Deterministic `stop` for the work loop, run by the `stop` RPC the TUI's control word
 * dispatches (see `src/tui/work-stop.ts`). It disarms the watcher and drops the idle-probe
 * cache first, then cleans up best-effort: legacy "Work Loop" automations targeting the
 * session and the session's handoff note.
 *
 * Cleanup failures are logged, never rethrown: the user's stop must win even when storage,
 * the session read or the host automation API is down. Nothing here sends a prompt, so a stop
 * costs no model tokens or compute.
 */
import { errorMessage } from "../../core/errors/index.ts"
import type { Logger } from "../../runtime/ports.ts"
import { WORK_AUTOMATION_NAME } from "./work-directive.ts"

/**
 * The legacy automation surface goal-loop uses. The installed plugin types (2.0.29) predate
 * the host's `experimental.automation`, so the runtime shape is declared here and read
 * structurally instead of pinning a newer plugin package.
 */
export interface LegacyAutomation {
  readonly id: string
  readonly name?: string
  readonly sessionID?: string
}
export interface LegacyAutomationApi {
  list(input?: { readonly sessionID?: string }): Promise<readonly LegacyAutomation[]>
  delete(input: { readonly automationID: string }): Promise<unknown>
}

/** Reads the host automation API off `ctx.experimental`; absent on hosts that do not expose it. */
export const legacyAutomationApi = (experimental: unknown): LegacyAutomationApi | undefined => {
  const automation = (experimental as { automation?: Partial<LegacyAutomationApi> } | null | undefined)?.automation
  if (!automation || typeof automation.list !== "function" || typeof automation.delete !== "function") return undefined
  return automation as LegacyAutomationApi
}

export interface WorkStopDeps {
  /** The live arm; disarmed before any cleanup. */
  readonly watcher: { isArmed(sessionID: string): boolean; stop(sessionID: string): void }
  /** Drops the idle probe's per-session blocker cache. */
  readonly forgetProbe: (sessionID: string) => void
  /** The session's project directory, the handoff note's base. */
  readonly projectDirectory: (sessionID: string) => Promise<string>
  /** Legacy automation surface; absent skips that cleanup. */
  readonly automations?: LegacyAutomationApi
  /** Deletes the session's handoff note. */
  readonly removeHandoff: (projectDirectory: string, sessionID: string) => Promise<void>
  readonly log: Pick<Logger, "warn">
}

export interface WorkStopResult {
  /** Whether a work-loop arm was present before the stop; cleanup runs either way. */
  readonly stopped: boolean
}

export const stopWorkSession = async (deps: WorkStopDeps, sessionID: string): Promise<WorkStopResult> => {
  const stopped = deps.watcher.isArmed(sessionID)
  // Disarm first and synchronously: nothing below may keep the loop waking.
  deps.watcher.stop(sessionID)
  deps.forgetProbe(sessionID)
  const warn = (what: string, error: unknown): void => {
    try {
      deps.log.warn(`goal work-loop stop: ${what} failed`, { sessionID, error: errorMessage(error) })
    } catch {
      // The stop already happened; a broken logger must not turn cleanup into a rejection.
    }
  }
  const automations = deps.automations
  if (automations) {
    try {
      for (const automation of await automations.list({ sessionID })) {
        if (automation.name !== WORK_AUTOMATION_NAME) continue
        try {
          await automations.delete({ automationID: automation.id })
        } catch (error) {
          warn("legacy automation delete", error)
        }
      }
    } catch (error) {
      warn("legacy automation list", error)
    }
  }
  try {
    await deps.removeHandoff(await deps.projectDirectory(sessionID), sessionID)
  } catch (error) {
    warn("handoff note delete", error)
  }
  return { stopped }
}

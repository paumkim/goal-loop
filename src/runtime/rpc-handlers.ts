import { errorMessage } from "../core/errors/index.ts"
import type { WorkLoopSnapshot } from "../core/foundation/types.ts"
import { isRecord } from "../core/coordinator/wire.ts"
import type { Logger } from "./ports.ts"

const sessionIDOf = (input: unknown): string => {
  const id = isRecord(input) ? input.sessionID : undefined
  if (typeof id !== "string" || id === "") throw new Error("sessionID is required")
  return id
}

/**
 * Builds the RPC handlers for goal-loop's work-loop surface. Malformed input keeps the benign
 * `work: null` / `stopped: false`; a failed read or stop rejects after warning so the TUI keeps its
 * last paint (read) or reports the failure (stop) instead of pretending it succeeded.
 */
export function createRpcHandlers(deps: {
  log: Logger
  /** Live work-loop state; absent in lightweight constructions, which then answer `work: null`. */
  workStatus?: (sessionID: string) => WorkLoopSnapshot | null | undefined | Promise<WorkLoopSnapshot | null | undefined>
  /** Disarms the session's work loop and cleans its leftovers; absent answers `stopped: false`. */
  workStop?: (sessionID: string) => { stopped: boolean } | Promise<{ stopped: boolean }>
  /** Starts a live tab for the manual `@tab` trigger; absent answers `tabID: null`. */
  newTab?: (sessionID: string, prompt: string) => { tabID: string | null; title: string } | Promise<{ tabID: string | null; title: string }>
}) {
  // Fenced: every handler here is total, so a throwing logger must never turn a benign
  // fallback into a thrown error on its way out.
  const warn = (what: string, error: unknown): void => {
    try {
      deps.log.warn(`goal rpc ${what} failed`, { error: errorMessage(error) })
    } catch {
      // The fallback this warning accompanies is the contract; the log line is not.
    }
  }

  const work = async (input: unknown): Promise<{ work: WorkLoopSnapshot | null }> => {
    // Malformed input keeps the benign null; a failed status read rejects so the TUI poller
    // keeps its last paint instead of clearing the loop indicator on a transient failure.
    // No workStatus dep (lightweight constructions) still answers a proved null.
    let sessionID: string
    try {
      sessionID = sessionIDOf(input)
    } catch (error) {
      warn("work", error)
      return { work: null }
    }
    try {
      return { work: (await deps.workStatus?.(sessionID)) ?? null }
    } catch (error) {
      warn("work", error)
      throw error
    }
  }

  const stop = async (input: unknown): Promise<{ stopped: boolean }> => {
    // Malformed input cannot name a session to disarm: warn and answer the benign false.
    let sessionID: string
    try {
      sessionID = sessionIDOf(input)
    } catch (error) {
      warn("stop", error)
      return { stopped: false }
    }
    try {
      return (await deps.workStop?.(sessionID)) ?? { stopped: false }
    } catch (error) {
      warn("stop", error)
      throw error
    }
  }

  const newTab = async (input: unknown): Promise<{ tabID: string | null; title: string }> => {
    // Malformed input cannot name the calling session or carry a task: warn and answer the benign null.
    let sessionID: string
    const prompt = isRecord(input) && typeof input.prompt === "string" ? input.prompt : ""
    try {
      sessionID = sessionIDOf(input)
      if (prompt.trim() === "") throw new Error("prompt is required")
    } catch (error) {
      warn("newTab", error)
      return { tabID: null, title: "" }
    }
    try {
      return (await deps.newTab?.(sessionID, prompt)) ?? { tabID: null, title: "" }
    } catch (error) {
      warn("newTab", error)
      throw error
    }
  }

  return { work, stop, newTab }
}

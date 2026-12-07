import { errorMessage } from "../core/errors/index.ts"
import type { GoalSnapshot, UsageSnapshot, WorkLoopSnapshot } from "../core/foundation/types.ts"
import { isRecord } from "../core/coordinator/wire.ts"
import type { Logger } from "./ports.ts"

/** Structural view of the controller surface the RPC handlers need (GoalController satisfies it). */
export interface RpcGoalController {
  peekSnapshot(sessionID: string, spend?: UsageSnapshot, contextSize?: number, contextLimit?: number): Promise<GoalSnapshot | null>
  peekList(): Promise<GoalSnapshot[]>
  spend(sessionID: string): Promise<UsageSnapshot | undefined>
  /** Absolute estimated prompt tokens; implementations without a context estimate simply omit it. */
  contextSize?(sessionID: string): Promise<number | undefined>
  /** The selected model's usable context window; implementations without a model catalog simply omit it. */
  contextLimit?(sessionID: string): Promise<number | undefined>
  status(sessionID: string): Promise<void>
  clear(sessionID: string): boolean
}

const sessionIDOf = (input: unknown): string => {
  const id = isRecord(input) ? input.sessionID : undefined
  if (typeof id !== "string" || id === "") throw new Error("sessionID is required")
  return id
}

/**
 * Builds the RPC handlers for the goal plugin. Malformed input yields the benign fallback
 * (`goal: null`, `cleared: false`) — a client bug destroys no server-side state. But a failed
 * READ (`get` peek, `list`, `work` status) rejects after warning: `goal: null`/`goals: []` are
 * the proved-absent answers clients act on (the TUI intake evicts a live entry on null, the
 * foreign-goals dialog drops its stale flag on []), so folding a transient failure into them
 * destroyed live chrome as if the goal/list were proved gone. Every real client already handles
 * rejection — the TUI stale guards keep the cached snapshot and retry, the e2e poll retries —
 * and `status`/`clear` stay total because their failures change no client state.
 */
export function createRpcHandlers(deps: {
  controller: RpcGoalController
  log: Logger
  /** Live work-loop state; absent in lightweight constructions, which then answer `work: null`. */
  workStatus?: (sessionID: string) => WorkLoopSnapshot | null | undefined | Promise<WorkLoopSnapshot | null | undefined>
}) {
  const { controller, log } = deps
  // Fenced: every handler here is total, so a throwing logger must never turn a benign
  // fallback into a thrown error on its way out.
  const warn = (what: string, error: unknown): void => {
    try {
      log.warn(`goal rpc ${what} failed`, { error: errorMessage(error) })
    } catch {
      // The fallback this warning accompanies is the contract; the log line is not.
    }
  }

  const get = async (input: unknown): Promise<{ goal: GoalSnapshot | null }> => {
    // Malformed input is a client bug: keep the benign null (no client state rides on it).
    let sessionID: string
    try {
      sessionID = sessionIDOf(input)
    } catch (error) {
      warn("get", error)
      return { goal: null }
    }
    // Reads never adopt: peekSnapshot reads storage fresh (or memory) and writes nothing.
    // Spend/context are optional telemetry: a failed read warns and yields a snapshot without
    // them. The peek itself is the goal read — a failure rejects (warned first) so the client
    // keeps its cached snapshot instead of evicting a live goal on a proved-absent-shaped null.
    const spend = await controller.spend(sessionID).catch((error) => {
      warn("get spend", error)
      return undefined
    })
    // Optional so lightweight implementations of the controller surface keep working.
    const contextSize = await controller.contextSize?.(sessionID).catch((error) => {
      warn("get contextSize", error)
      return undefined
    })
    const contextLimit = await controller.contextLimit?.(sessionID).catch((error) => {
      warn("get contextLimit", error)
      return undefined
    })
    try {
      return { goal: await controller.peekSnapshot(sessionID, spend, contextSize, contextLimit) }
    } catch (error) {
      warn("get peek", error)
      throw error
    }
  }

  const list = async (): Promise<{ goals: GoalSnapshot[] }> => {
    // A failed read rejects (warned first): `goals: []` is the proved-empty answer the TUI
    // dialog acts on by clearing its last-known foreign goals and dropping the stale flag.
    try {
      return { goals: await controller.peekList() }
    } catch (error) {
      warn("list", error)
      throw error
    }
  }

  const status = async (input: unknown): Promise<Record<string, never>> => {
    try {
      await controller.status(sessionIDOf(input))
    } catch (error) {
      warn("status", error)
    }
    return {}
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

  const clear = async (input: unknown): Promise<{ cleared: boolean }> => {
    try {
      return { cleared: controller.clear(sessionIDOf(input)) }
    } catch (error) {
      warn("clear", error)
      return { cleared: false }
    }
  }

  return { get, list, status, work, clear }
}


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
 * Builds the RPC handlers for the goal plugin. Every handler is total: a missing or malformed input,
 * a broken controller or a storage failure yields a benign fallback (`goal: null`, `goals: []`, `cleared: false`)
 * instead of an exception that surfaces to the client as an HTTP 500.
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
    try {
      const sessionID = sessionIDOf(input)
      // Reads never adopt: peekSnapshot reads storage fresh (or memory) and writes nothing.
      // Each read keeps its benign fallback, but warns first: folding a failure to
      // undefined/null in silence made a broken read indistinguishable from a missing goal.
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
      return {
        goal: await controller.peekSnapshot(sessionID, spend, contextSize, contextLimit).catch((error) => {
          warn("get peek", error)
          return null
        }),
      }
    } catch (error) {
      warn("get", error)
      return { goal: null }
    }
  }

  const list = async (): Promise<{ goals: GoalSnapshot[] }> => {
    try {
      return { goals: await controller.peekList() }
    } catch (error) {
      warn("list", error)
      return { goals: [] }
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
    try {
      const sessionID = sessionIDOf(input)
      return { work: (await deps.workStatus?.(sessionID)) ?? null }
    } catch (error) {
      warn("work", error)
      return { work: null }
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


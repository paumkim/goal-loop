import { errorMessage, errorSignature } from "../../core/errors/index.ts"
import type { StoragePort } from "../../runtime/ports.ts"
import { keyFor, type WorkWatchRecord } from "./work-record.ts"
import { workFlowKey } from "./work-flow-report.ts"
import type { WatcherLog, WorkWatchState } from "./work-watcher-types.ts"

export interface WorkWatcherStoreDeps {
  readonly storage: StoragePort | undefined
  readonly chains: Map<string, Promise<void>>
  readonly epochs: Map<string, number>
  readonly log: WatcherLog
}

export interface WorkWatcherStore {
  readonly saveState: (sessionID: string, state: WorkWatchState) => Promise<void>
  readonly remove: (sessionID: string, state?: WorkWatchState) => Promise<void>
}

/** Owns durable work-arm writes; watcher state transitions remain in the watcher. */
export function createWorkWatcherStore(deps: WorkWatcherStoreDeps): WorkWatcherStore {
  const { storage, chains, epochs, log } = deps
  const persist = (sessionID: string, write: () => Promise<void>, failureMessage = "goal work-loop state persist failed"): Promise<void> => {
    if (!storage) return Promise.resolve()
    epochs.set(sessionID, (epochs.get(sessionID) ?? 0) + 1)
    const previous = chains.get(sessionID) ?? Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(write)
      .then(() => {
        if (chains.get(sessionID) === next) chains.delete(sessionID)
      })
      .catch((error) => {
        // Memory is fresher than storage: the chain stays so hydrate cannot overrule it.
        log.warn(failureMessage, { sessionID, error: errorSignature(error) })
      })
    chains.set(sessionID, next)
    return next
  }
  const recordForState = (sessionID: string, state: WorkWatchState | undefined, stopped = false): WorkWatchRecord => {
    const fallbackTo = state?.flowFallback ? workFlowKey(state.flowFallback.to) : undefined
    const recentReportKeys = state?.recentReportKeys?.length
      ? state.recentReportKeys
      : state && state.lastReportKey !== undefined ? [state.lastReportKey] : undefined
    return {
      version: 1,
      sessionID,
      reportSeen: state?.reportSeen ?? false,
      idleSinceMs: state?.idleSince,
      armedAtMs: state?.armedAtMs ?? 0,
      stepIndex: state?.stepIndex,
      modelHealth: state?.health,
      exhaustedStreak: state?.exhaustedStreak,
      blockedReportStreak: state?.blockedReportStreak,
      beltLength: state?.beltLength,
      flow: state?.flow ? workFlowKey(state.flow) : undefined,
      flowFallback: state?.flowFallback && fallbackTo ? { fromKey: state.flowFallback.fromKey, to: fallbackTo } : undefined,
      recentReportKeys,
      lastReportKey: recentReportKeys?.at(-1) ?? state?.lastReportKey,
      ...(stopped ? { stopped: true } : {}),
    }
  }
  const saveState = (sessionID: string, state: WorkWatchState): Promise<void> =>
    persist(sessionID, () => storage!.set(keyFor(sessionID), recordForState(sessionID, state)))
  const remove = (sessionID: string, state?: WorkWatchState): Promise<void> =>
    persist(sessionID, async () => {
      const key = keyFor(sessionID)
      let tombstoneFailed = false
      let tombstoneError: unknown
      try {
        await storage!.set(key, recordForState(sessionID, state, true))
      } catch (error) {
        tombstoneFailed = true
        tombstoneError = error
      }
      try {
        await storage!.remove(key)
      } catch (error) {
        if (tombstoneFailed) {
          throw new Error(`durable stop failed: tombstone write: ${errorMessage(tombstoneError)}; removal: ${errorMessage(error)}`)
        }
        throw error
      }
    }, "goal work-loop stop: durable arm removal failed")
  return { saveState, remove }
}

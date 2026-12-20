import { errorSignature } from "../../core/errors/index.ts"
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
  readonly remove: (sessionID: string) => void
}

/** Owns durable work-arm writes; watcher state transitions remain in the watcher. */
export function createWorkWatcherStore(deps: WorkWatcherStoreDeps): WorkWatcherStore {
  const { storage, chains, epochs, log } = deps
  const persist = (sessionID: string, write: () => Promise<void>): Promise<void> => {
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
        log.warn("goal work-loop state persist failed", { sessionID, error: errorSignature(error) })
      })
    chains.set(sessionID, next)
    return next
  }
  const saveState = (sessionID: string, state: WorkWatchState): Promise<void> =>
    persist(sessionID, () => {
      const fallbackTo = state.flowFallback ? workFlowKey(state.flowFallback.to) : undefined
      const recentReportKeys = state.recentReportKeys?.length
        ? state.recentReportKeys
        : state.lastReportKey !== undefined ? [state.lastReportKey] : undefined
      return storage!.set(keyFor(sessionID), {
        version: 1,
        sessionID,
        reportSeen: state.reportSeen,
        idleSinceMs: state.idleSince,
        armedAtMs: state.armedAtMs,
        stepIndex: state.stepIndex,
        modelHealth: state.health,
        exhaustedStreak: state.exhaustedStreak,
        blockedReportStreak: state.blockedReportStreak,
        beltLength: state.beltLength,
        flow: state.flow ? workFlowKey(state.flow) : undefined,
        flowFallback: state.flowFallback && fallbackTo ? { fromKey: state.flowFallback.fromKey, to: fallbackTo } : undefined,
        recentReportKeys,
        lastReportKey: recentReportKeys?.at(-1) ?? state.lastReportKey,
      } satisfies WorkWatchRecord)
    })
  const remove = (sessionID: string): void => {
    void persist(sessionID, () => storage!.remove(keyFor(sessionID)))
  }
  return { saveState, remove }
}

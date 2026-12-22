import { errorMessage, errorSignature } from "../../core/errors/index.ts"
import { advanceScanCursor, type StoragePort } from "../../runtime/ports.ts"
import { keyFor, parseRecord, versionedKeyFor, type WorkWatchRecord } from "./work-record.ts"
import { workFlowKey } from "./work-flow-report.ts"
import { parseStopIntent, stopAppliesToArm, stopHintKeyFor, stopKeyFor, WORK_STOP_PREFIX, type WorkStopIntent } from "./work-watcher-intent.ts"
import type { WatcherLog, WorkWatchState } from "./work-watcher-types.ts"

export interface WorkWatcherStoreDeps {
  readonly storage: StoragePort | undefined
  readonly chains: Map<string, Promise<void>>
  readonly epochs: Map<string, number>
  readonly log: WatcherLog
}

export interface WorkWatcherStore {
  readonly saveState: (sessionID: string, state: WorkWatchState) => Promise<void>
  readonly remove: (sessionID: string, state: WorkWatchState | undefined, stopIntent: WorkStopIntent) => Promise<void>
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
      ...(state?.armId === undefined ? {} : { armId: state.armId }),
      ...(state?.armOrder === undefined ? {} : { armOrder: state.armOrder }),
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
  const repairStaleWrite = async (sessionID: string, state: WorkWatchState): Promise<void> => {
    let hint
    try {
      hint = parseStopIntent(stopHintKeyFor(sessionID), await storage!.get(stopHintKeyFor(sessionID)), true)
    } catch {
      return
    }
    const identity = { ...(state.armId === undefined ? {} : { armId: state.armId }), order: state.armOrder ?? state.armedAtMs }
    if (!hint || !stopAppliesToArm(hint, identity)) return
    if (state.armId !== undefined) {
      try {
        await storage!.remove(versionedKeyFor(sessionID, state.armId))
      } catch {
        // Hydration retries the repair; a failed cleanup must not undo the durable stop.
      }
    }
    try {
      const main = parseRecord(keyFor(sessionID), await storage!.get(keyFor(sessionID)))
      if (!main) return
      const sameArm = main.armId === state.armId || (main.armId === undefined && state.armId === undefined)
      if (sameArm && (main.armOrder ?? main.armedAtMs) <= hint.order) await storage!.remove(keyFor(sessionID))
    } catch {
      // Hydration retries the repair; the stop intent remains authoritative.
    }
  }
  const saveState = (sessionID: string, state: WorkWatchState): Promise<void> =>
    persist(sessionID, async () => {
      const record = recordForState(sessionID, state)
      // Versioned records are authoritative; the original key remains a compatibility mirror.
      if (state.armId !== undefined) await storage!.set(versionedKeyFor(sessionID, state.armId), record)
      await storage!.set(keyFor(sessionID), record)
      await repairStaleWrite(sessionID, state)
    })
  const pruneStopHistory = async (sessionID: string): Promise<void> => {
    const prefix = `${WORK_STOP_PREFIX}${sessionID}/`
    const records: Array<{ readonly key: string; readonly stop: WorkStopIntent }> = []
    let after: string | undefined
    const seenCursors = new Set<string>()
    try {
      do {
        const page = await storage!.scan({ prefix, limit: 200, ...(after ? { after } : {}) })
        for (const entry of page.entries) {
          const stop = parseStopIntent(entry.key, entry.value)
          if (stop?.sessionID === sessionID) records.push({ key: entry.key, stop })
        }
        after = advanceScanCursor(after, page.next, seenCursors)
      } while (after)
    } catch {
      return
    }
    if (records.length < 2) return
    const latest = records.reduce((current, candidate) =>
      candidate.stop.order > current.stop.order || (candidate.stop.order === current.stop.order && candidate.stop.operationId > current.stop.operationId) ? candidate : current,
    )
    await Promise.all(records.filter((entry) => entry !== latest).map(async (entry) => {
      try {
        await storage!.remove(entry.key)
      } catch {
        // A later stop or hydration can retry pruning; never make stop intent unsafe.
      }
    }))
  }
  const writeStop = async (sessionID: string, stopIntent: WorkStopIntent): Promise<{ readonly durable: boolean }> => {
    const results = await Promise.allSettled([
      storage!.set(stopKeyFor(sessionID, stopIntent.operationId), stopIntent),
      storage!.set(stopHintKeyFor(sessionID), stopIntent),
    ])
    const durable = results.some((result) => result.status === "fulfilled")
    if (!durable) {
      const failure = results.find((result) => result.status === "rejected")
      log.warn("goal work-loop stop: durable arm removal failed", {
        sessionID,
        error: errorSignature(failure?.status === "rejected" ? failure.reason : undefined),
      })
    }
    if (durable) await pruneStopHistory(sessionID)
    return { durable }
  }
  const remove = (sessionID: string, state: WorkWatchState | undefined, stopIntent: WorkStopIntent): Promise<void> => {
    if (!storage) return Promise.resolve()
    // Stop intent bypasses the old write chain: a hung older save must not postpone the user's stop.
    const stopWrite = writeStop(sessionID, stopIntent)
    const cleanup = persist(sessionID, async () => {
      const stop = await stopWrite
      const key = keyFor(sessionID)
      let tombstoneFailed = false
      let tombstoneError: unknown
      try {
        await storage!.set(key, recordForState(sessionID, state, true))
      } catch (error) {
        tombstoneFailed = true
        tombstoneError = error
      }
      // Without a durable stop record, leave the tombstone in place as the fallback.
      if (!stop.durable) return
      try {
        await storage!.remove(key)
      } catch (error) {
        if (tombstoneFailed) {
          throw new Error(`durable stop failed: tombstone write: ${errorMessage(tombstoneError)}; removal: ${errorMessage(error)}`)
        }
        throw error
      }
      if (state?.armId !== undefined) await storage!.remove(versionedKeyFor(sessionID, state.armId))
    }, "goal work-loop stop: durable arm removal failed")
    return Promise.all([stopWrite, cleanup]).then(() => {})
  }
  return { saveState, remove }
}

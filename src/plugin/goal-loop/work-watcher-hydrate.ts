import { errorSignature } from "../../core/errors/index.ts"
import { advanceScanCursor, type StoragePort } from "../../runtime/ports.ts"
import { EMPTY_MODEL_HEALTH } from "./work-model.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import type { BeltStep } from "./work-belt.ts"
import { parseRecord, RECORD_PREFIX } from "./work-record.ts"
import { workFlowFromKey } from "./work-flow-report.ts"
import { isReaFlow } from "./rea-permissions.ts"
import { mergeReportKeyHistories } from "./work-report-keys.ts"
import type { WorkFlow } from "./work-flow.ts"
import type { ResolveFlowForSession } from "./work-watcher-flow.ts"
import type { FlowResolution, PendingWorkReport, WatcherLog, WorkWatchState } from "./work-watcher-types.ts"

export interface WorkWatcherHydratorDeps {
  readonly storage: StoragePort | undefined
  readonly sessions: Map<string, WorkWatchState>
  readonly epochs: Map<string, number>
  readonly chains: Map<string, Promise<void>>
  readonly armGenerations: Map<string, number>
  readonly flowPending: Set<string>
  readonly flowUnresolved: Set<string>
  readonly flowResolutions: Map<string, FlowResolution>
  readonly pendingReports: Map<string, PendingWorkReport[]>
  readonly lastInvalidRecordError: Map<string, string>
  readonly nextArmGeneration: (sessionID: string) => number
  readonly warnInvalidRecordOnce: (sessionID: string) => void
  readonly flowFor: ((sessionID: string) => Promise<WorkFlow | undefined>) | undefined
  readonly beltFor: ((sessionID: string, flow?: WorkFlow) => Promise<readonly BeltStep[] | undefined>) | undefined
  readonly belt: readonly BeltStep[] | undefined
  readonly flow: WorkFlow
  readonly resolveFlowForSession: ResolveFlowForSession
  readonly flushReports: (sessionID: string) => void
  readonly log: WatcherLog
}

export interface WorkWatcherHydrator {
  readonly hydrate: () => Promise<void>
}

/** Owns durable state scanning, restoration, and the shared hydration promise. */
export function createWatcherHydrator(deps: WorkWatcherHydratorDeps): WorkWatcherHydrator {
  const { storage, sessions, epochs, chains, armGenerations, flowPending, flowUnresolved, flowResolutions, pendingReports, lastInvalidRecordError, nextArmGeneration, warnInvalidRecordOnce, flowFor, beltFor, belt, flow, resolveFlowForSession, flushReports, log } = deps
  let hydration: Promise<void> | undefined
  const reaRestores = new Map<string, { readonly generation: number; readonly flow: WorkFlow }>()
  const generationFor = (sessionID: string): number => armGenerations.get(sessionID) ?? 0
  const isReaKey = (key: string | undefined): boolean => key === "rea" || key?.startsWith("rea:") === true
  const restoreReaIdentity = (recordFlow: string | undefined, restored: WorkWatchState, sessionID: string): void => {
    if (recordFlow !== undefined && !isReaKey(recordFlow)) return
    const live = sessions.get(sessionID)
    const generation = generationFor(sessionID)
    const settledLiveRea = live !== undefined
      && isReaFlow(live.flow)
      && !flowPending.has(sessionID)
      && !flowUnresolved.has(sessionID)
    if (settledLiveRea) {
      reaRestores.set(sessionID, { generation, flow: live.flow! })
      restored.flow = live.flow
      restored.flowFallback = live.flowFallback ?? restored.flowFallback
      return
    }
    const cached = reaRestores.get(sessionID)
    if (cached?.generation === generation) restored.flow = cached.flow
  }
  const restore = async (): Promise<void> => {
    if (!storage) return
    for (const [sessionID, state] of sessions) {
      if (!state.flow && flowFor) flowUnresolved.add(sessionID)
    }
    try {
      const stored = new Map<string, WorkWatchState>()
      const stoppedSessions = new Set<string>()
      // The epoch each session had when this scan started: anything newer is not in the snapshot.
      const epochAtScan = new Map(epochs)
      const invalidSessions = new Set<string>()
      let after: string | undefined
      const seenCursors = new Set<string>()
      do {
        const page = await storage.scan({ prefix: RECORD_PREFIX, limit: 200, ...(after ? { after } : {}) })
        for (const entry of page.entries) {
          const record = parseRecord(entry.key, entry.value)
          if (record) {
            if (record.stopped) {
              stoppedSessions.add(record.sessionID)
              lastInvalidRecordError.delete(record.sessionID)
              continue
            }
            const fallback = record.flowFallback
            const fallbackTo = fallback ? workFlowFromKey(fallback.to) : undefined
            const restored: WorkWatchState = {
              reportSeen: record.reportSeen,
              idleSince: record.idleSinceMs,
              armedAtMs: record.armedAtMs,
              stepIndex: record.stepIndex ?? 0,
              health: record.modelHealth ?? EMPTY_MODEL_HEALTH,
              exhaustedStreak: record.exhaustedStreak ?? 0,
              blockedReportStreak: record.blockedReportStreak ?? 0,
              beltLength: record.beltLength,
              flow: record.flow === undefined ? undefined : workFlowFromKey(record.flow),
              flowFallback: fallback && fallbackTo ? { fromKey: fallback.fromKey, to: fallbackTo } : undefined,
              recentReportKeys: record.recentReportKeys ?? [],
              lastReportKey: record.lastReportKey ?? record.recentReportKeys?.at(-1),
            }
            const live = sessions.get(record.sessionID)
            restoreReaIdentity(record.flow, restored, record.sessionID)
            // Legacy/unknown-flow records may lack a flow key. Prefer live metadata rather
            // than erasing it on the hydrate that follows an arm or a blocked report.
            if (live && record.flow === undefined) {
              restored.flow = live.flow ?? restored.flow
              restored.flowFallback = live.flowFallback ?? restored.flowFallback
              restored.recentReportKeys = mergeReportKeyHistories(restored.recentReportKeys, live.recentReportKeys, live.lastReportKey === undefined ? undefined : [live.lastReportKey])
              restored.lastReportKey = restored.recentReportKeys.at(-1) ?? live.lastReportKey
            }
            if (live && record.beltLength === undefined) restored.beltLength = live.beltLength ?? restored.beltLength
            stored.set(record.sessionID, restored)
            lastInvalidRecordError.delete(record.sessionID)
          } else {
            // A corrupt record is not proof of a stop (which removes the key): warn once, and
            // shield only this session below so its live arm survives, never every absent arm.
            invalidSessions.add(entry.key.slice(RECORD_PREFIX.length))
            warnInvalidRecordOnce(entry.key.slice(RECORD_PREFIX.length))
          }
        }
        after = advanceScanCursor(after, page.next, seenCursors)
      } while (after)
      // A session with a write still in flight owns fresher truth than this scan; so does one
      // whose write started or completed after the scan began. Leave both alone.
      const unchangedSinceScan = (sessionID: string): boolean => (epochs.get(sessionID) ?? 0) === (epochAtScan.get(sessionID) ?? 0)
      for (const [sessionID, state] of stored) {
        if (!chains.has(sessionID) && unchangedSinceScan(sessionID)) sessions.set(sessionID, state)
      }
      // A scan with no invalid record re-arms the invalid-record report for every session.
      if (invalidSessions.size === 0) lastInvalidRecordError.clear()
      // Disarm sessions whose record is gone or explicitly stopped: a corrupt record shields
      // only its own session, so it cannot resurrect an unrelated stopped arm.
      for (const sessionID of [...sessions.keys()]) {
        if (chains.has(sessionID) || !unchangedSinceScan(sessionID) || invalidSessions.has(sessionID)) continue
        if (stored.has(sessionID) && !stoppedSessions.has(sessionID)) continue
        nextArmGeneration(sessionID)
        flowPending.delete(sessionID)
        flowUnresolved.delete(sessionID)
        flowResolutions.delete(sessionID)
        pendingReports.delete(sessionID)
        reaRestores.delete(sessionID)
        sessions.delete(sessionID)
        lastInvalidRecordError.delete(sessionID)
      }
      const flowRestores: Promise<void>[] = []
      for (const [sessionID, state] of sessions) {
        if (!flowFor && !beltFor) {
          if (!state.flow) state.flow = flow
          if (state.beltLength === undefined) {
            const fallbackBelt = state.flow === maintainFlow ? belt ?? state.flow.defaultBelt : state.flow.defaultBelt
            state.beltLength = fallbackBelt.length
          }
          flowPending.delete(sessionID)
          flowUnresolved.delete(sessionID)
          reaRestores.delete(sessionID)
          continue
        }
        const generation = generationFor(sessionID)
        const cached = reaRestores.get(sessionID)
        if (!state.flow && cached?.generation === generation) state.flow = cached.flow
        const rea = isReaFlow(state.flow)
        const metadataComplete = state.flow !== undefined && state.beltLength !== undefined
        if (metadataComplete && rea && cached?.generation === generation && !flowPending.has(sessionID) && !flowUnresolved.has(sessionID)) {
          flowUnresolved.delete(sessionID)
          continue
        }
        if (metadataComplete && state.flow && !flowPending.has(sessionID) && !rea) {
          reaRestores.delete(sessionID)
          flowUnresolved.delete(sessionID)
          continue
        }
        if (cached && cached.generation !== generation) reaRestores.delete(sessionID)
        if (flowUnresolved.has(sessionID)) reaRestores.delete(sessionID)
        flowUnresolved.add(sessionID)
        const restoration = resolveFlowForSession(sessionID, state, generation, "restore")
          .then(() => {
            if (generationFor(sessionID) !== generation) return
            const current = sessions.get(sessionID)
            if (flowPending.has(sessionID) || flowUnresolved.has(sessionID)) {
              reaRestores.delete(sessionID)
              return
            }
            if (isReaFlow(current?.flow)) reaRestores.set(sessionID, { generation, flow: current!.flow! })
            else reaRestores.delete(sessionID)
          })
        flowRestores.push(restoration)
      }
      await Promise.all(flowRestores)
      for (const sessionID of [...pendingReports.keys()]) {
        if (!sessions.has(sessionID)) pendingReports.delete(sessionID)
        else flushReports(sessionID)
      }
    } catch (error) {
      log.warn("goal work-loop state restore failed", { error: errorSignature(error) })
    }
  }
  const hydrate = (): Promise<void> => {
    if (hydration) return hydration
    const pending = restore()
    hydration = pending
    void pending.then(() => {
      if (hydration === pending) hydration = undefined
    }, () => {
      if (hydration === pending) hydration = undefined
    })
    return pending
  }
  return { hydrate }
}

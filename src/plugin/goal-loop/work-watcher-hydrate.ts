import { errorSignature } from "../../core/errors/index.ts"
import { advanceScanCursor, type StoragePort } from "../../runtime/ports.ts"
import { EMPTY_MODEL_HEALTH } from "./work-model.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import type { BeltStep } from "./work-belt.ts"
import { keyFor, parseRecord, RECORD_PREFIX, versionedKeyFor, type WorkWatchRecord } from "./work-record.ts"
import { workFlowFromKey } from "./work-flow-report.ts"
import { isReaFlow } from "./rea-permissions.ts"
import { mergeReportKeyHistories } from "./work-report-keys.ts"
import type { WorkFlow } from "./work-flow.ts"
import type { ResolveFlowForSession } from "./work-watcher-flow.ts"
import {
  compareWorkArmIdentity,
  parseStopIntent,
  stopAppliesToArm,
  WORK_STOP_HINT_PREFIX,
  WORK_STOP_PREFIX,
  type WorkArmIdentity,
  type WorkStopIntent,
} from "./work-watcher-intent.ts"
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

interface ArmCandidate {
  readonly sessionID: string
  readonly identity: WorkArmIdentity
  readonly state: WorkWatchState
  readonly versioned: boolean
}

/** Owns durable state scanning, restoration, and the shared hydration promise. */
export function createWatcherHydrator(deps: WorkWatcherHydratorDeps): WorkWatcherHydrator {
  const { storage, sessions, epochs, chains, armGenerations, flowPending, flowUnresolved, flowResolutions, pendingReports, lastInvalidRecordError, nextArmGeneration, warnInvalidRecordOnce, flowFor, beltFor, belt, flow, resolveFlowForSession, flushReports, log } = deps
  let hydration: Promise<void> | undefined
  const reaRestores = new Map<string, { readonly generation: number; readonly flow: WorkFlow }>()
  const generationFor = (sessionID: string): number => armGenerations.get(sessionID) ?? 0
  const isReaKey = (key: string | undefined): boolean => key === "rea" || key?.startsWith("rea:") === true
  const identityForState = (state: WorkWatchState): WorkArmIdentity => ({
    ...(state.armId === undefined ? {} : { armId: state.armId }),
    order: state.armOrder ?? state.armedAtMs,
  })
  const identityForRecord = (record: WorkWatchRecord): WorkArmIdentity => ({
    ...(record.armId === undefined ? {} : { armId: record.armId }),
    order: record.armOrder ?? record.armedAtMs,
  })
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
  const stateFromRecord = (record: WorkWatchRecord): WorkWatchState => {
    const fallback = record.flowFallback
    const fallbackTo = fallback ? workFlowFromKey(fallback.to) : undefined
    return {
      reportSeen: record.reportSeen,
      idleSince: record.idleSinceMs,
      armedAtMs: record.armedAtMs,
      ...(record.armId === undefined ? {} : { armId: record.armId }),
      ...(record.armOrder === undefined ? {} : { armOrder: record.armOrder }),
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
  }
  const disarmSession = (sessionID: string): void => {
    nextArmGeneration(sessionID)
    flowPending.delete(sessionID)
    flowUnresolved.delete(sessionID)
    flowResolutions.delete(sessionID)
    pendingReports.delete(sessionID)
    reaRestores.delete(sessionID)
    sessions.delete(sessionID)
    lastInvalidRecordError.delete(sessionID)
  }
  const installRestored = (sessionID: string, state: WorkWatchState): void => {
    const live = sessions.get(sessionID)
    if (live && (live.armId !== state.armId || (live.armOrder ?? live.armedAtMs) !== (state.armOrder ?? state.armedAtMs))) {
      nextArmGeneration(sessionID)
      flowPending.delete(sessionID)
      flowUnresolved.delete(sessionID)
      flowResolutions.delete(sessionID)
      pendingReports.delete(sessionID)
      reaRestores.delete(sessionID)
    }
    sessions.set(sessionID, state)
  }
  const reconcileSessions = (
    sessionIDs: ReadonlySet<string>,
    arms: ReadonlyMap<string, ArmCandidate[]>,
    stops: ReadonlyMap<string, WorkStopIntent[]>,
    mainRecords: ReadonlySet<string>,
    invalidSessions: ReadonlySet<string>,
    epochAtScan: ReadonlyMap<string, number>,
    chainsAtScan: ReadonlySet<string>,
  ): void => {
    const unchangedSinceScan = (sessionID: string): boolean => !chainsAtScan.has(sessionID) && (epochs.get(sessionID) ?? 0) === (epochAtScan.get(sessionID) ?? 0)
    for (const sessionID of sessionIDs) {
      const live = sessions.get(sessionID)
      const liveIdentity = live ? identityForState(live) : undefined
      const sessionStops = stops.get(sessionID) ?? []
      const candidates = (arms.get(sessionID) ?? []).filter((candidate) => !candidate.versioned || mainRecords.has(sessionID) || sessionStops.length > 0)
      let best: ArmCandidate | undefined
      for (const candidate of candidates) {
        if (!best || compareWorkArmIdentity(candidate.identity, best.identity) > 0 || (compareWorkArmIdentity(candidate.identity, best.identity) === 0 && candidate.versioned && !best.versioned)) best = candidate
      }
      const bestStopped = best !== undefined && sessionStops.some((stop) => stopAppliesToArm(stop, best.identity))
      const activeBest = bestStopped ? undefined : best
      // A newer durable arm replaces an older live arm even when an old write is still hung.
      if (activeBest && live && liveIdentity && (activeBest.identity.armId !== liveIdentity.armId) && compareWorkArmIdentity(activeBest.identity, liveIdentity) >= 0) {
        installRestored(sessionID, activeBest.state)
        continue
      }
      const liveStopped = live && liveIdentity !== undefined && sessionStops.some((stop) => stopAppliesToArm(stop, liveIdentity))
      if (liveStopped) {
        // A durable stop outranks a hung local write; the stale writer repairs itself later.
        disarmSession(sessionID)
        continue
      }
      if (bestStopped || (!best && sessionStops.length > 0)) continue
      if (activeBest) {
        if (!live) {
          if (!invalidSessions.has(sessionID)) installRestored(sessionID, activeBest.state)
          continue
        }
        const sameArm = activeBest.identity.armId === liveIdentity?.armId
        if (sameArm && !chains.has(sessionID) && unchangedSinceScan(sessionID) && !invalidSessions.has(sessionID)) sessions.set(sessionID, activeBest.state)
        continue
      }
      // Legacy absence is not proof of a stop while a local write is pending or failed.
      if (live && !chains.has(sessionID) && unchangedSinceScan(sessionID) && !invalidSessions.has(sessionID)) disarmSession(sessionID)
    }
  }
  const restore = async (): Promise<void> => {
    if (!storage) return
    for (const [sessionID, state] of sessions) {
      if (!state.flow && flowFor) flowUnresolved.add(sessionID)
    }
    try {
      const arms = new Map<string, ArmCandidate[]>()
      const stops = new Map<string, WorkStopIntent[]>()
      const mainRecords = new Set<string>()
      const invalidSessions = new Set<string>()
      const epochAtScan = new Map(epochs)
      const chainsAtScan = new Set(chains.keys())
      const addStop = (stop: WorkStopIntent): void => {
        const existing = stops.get(stop.sessionID) ?? []
        existing.push(stop)
        stops.set(stop.sessionID, existing)
      }
      const addArm = (candidate: ArmCandidate): void => {
        const sessionID = candidate.sessionID
        const existing = arms.get(sessionID) ?? []
        const duplicate = existing.findIndex((entry) => entry.identity.armId === candidate.identity.armId && entry.identity.order === candidate.identity.order)
        if (duplicate !== -1) {
          if (candidate.versioned && !existing[duplicate]!.versioned) existing[duplicate] = candidate
          return
        }
        existing.push(candidate)
        arms.set(sessionID, existing)
      }
      const scanPrefix = async (prefix: string, visit: (key: string, value: unknown) => void): Promise<void> => {
        let after: string | undefined
        const seenCursors = new Set<string>()
        do {
          const page = await storage!.scan({ prefix, limit: 200, ...(after ? { after } : {}) })
          for (const entry of page.entries) visit(entry.key, entry.value)
          after = advanceScanCursor(after, page.next, seenCursors)
        } while (after)
      }
      await scanPrefix(RECORD_PREFIX, (key, value) => {
        const record = parseRecord(key, value)
        if (!record) {
          const sessionID = key.slice(RECORD_PREFIX.length).split("/")[0] || key.slice(RECORD_PREFIX.length)
          invalidSessions.add(sessionID)
          warnInvalidRecordOnce(sessionID)
          return
        }
        if (key === keyFor(record.sessionID)) mainRecords.add(record.sessionID)
        if (record.stopped) {
          addStop({
            version: 1,
            sessionID: record.sessionID,
            order: record.armOrder ?? record.armedAtMs,
            operationId: `tombstone-${record.armId ?? "legacy"}`,
            ...(record.armId === undefined ? {} : { armId: record.armId }),
          })
          return
        }
        const restored = stateFromRecord(record)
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
        addArm({
          sessionID: record.sessionID,
          identity: identityForRecord(record),
          state: restored,
          versioned: record.armId !== undefined && key === versionedKeyFor(record.sessionID, record.armId),
        })
      })
      await scanPrefix(WORK_STOP_PREFIX, (key, value) => {
        const stop = parseStopIntent(key, value)
        if (stop) addStop(stop)
      })
      await scanPrefix(WORK_STOP_HINT_PREFIX, (key, value) => {
        const stop = parseStopIntent(key, value, true)
        if (stop) addStop(stop)
      })
      if (invalidSessions.size === 0) lastInvalidRecordError.clear()
      else for (const sessionID of [...lastInvalidRecordError.keys()]) {
        if (!invalidSessions.has(sessionID)) lastInvalidRecordError.delete(sessionID)
      }
      const sessionIDs = new Set([...arms.keys(), ...stops.keys(), ...sessions.keys()])
      reconcileSessions(sessionIDs, arms, stops, mainRecords, invalidSessions, epochAtScan, chainsAtScan)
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

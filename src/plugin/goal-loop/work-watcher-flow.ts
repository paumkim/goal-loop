import { errorSignature } from "../../core/errors/index.ts"
import type { WorkFlow } from "./work-flow.ts"
import { applyFlowFallback } from "./work-report.ts"
import { isWorkFlowResolutionError } from "./work-flow-resolve.ts"
import { failWakeResolution, type WakeResolutionContext } from "./work-watcher-resolve.ts"
import type { FlowResolution, WatcherLog, WorkWatchState } from "./work-watcher-types.ts"

export type ResolveFlowForSession = (
  sessionID: string,
  expected: WorkWatchState,
  generation: number,
  mode?: "arm" | "restore",
) => Promise<void>

export interface WorkFlowResolverDeps {
  readonly sessions: Map<string, WorkWatchState>
  readonly flowPending: Set<string>
  readonly flowUnresolved: Set<string>
  readonly flowResolutions: Map<string, FlowResolution>
  readonly armGenerations: Map<string, number>
  readonly flowFor: ((sessionID: string) => Promise<WorkFlow | undefined>) | undefined
  readonly fallbackFlow: WorkFlow | undefined
  readonly bounded: <T>(probe: Promise<T>) => Promise<T>
  readonly resolutionContext: WakeResolutionContext<WorkWatchState>
  readonly saveState: (sessionID: string, state: WorkWatchState) => Promise<void>
  readonly flushReports: (sessionID: string) => void
  readonly log: WatcherLog
}

/** Owns generation-scoped flow resolution and its pending/unresolved state transitions. */
export function createWorkFlowResolver(deps: WorkFlowResolverDeps): ResolveFlowForSession {
  const { sessions, flowPending, flowUnresolved, flowResolutions, armGenerations, flowFor, fallbackFlow, bounded, resolutionContext, saveState, flushReports, log } = deps
  return (sessionID, expected, generation, mode = "arm") => {
    const existing = flowResolutions.get(sessionID)
    if (existing?.generation === generation) return existing.promise
    flowPending.add(sessionID)
    flowUnresolved.add(sessionID)
    const clearResolution = (): void => {
      flowPending.delete(sessionID)
      flowResolutions.delete(sessionID)
      flowUnresolved.delete(sessionID)
    }
    const failResolution = (): void => {
      flowPending.delete(sessionID)
      flowResolutions.delete(sessionID)
      flowUnresolved.add(sessionID)
    }
    const resolution = (async (): Promise<WorkFlow | undefined> => {
      try {
        const resolved = await bounded(flowFor!(sessionID))
        const selected = resolved ?? fallbackFlow
        if (!selected) return undefined
        return mode === "arm" ? applyFlowFallback(sessions.get(sessionID), selected) : selected
      } catch (error) {
        log.warn(mode === "restore" ? "goal work-loop flow restore failed" : "goal work-loop flow resolve failed", { sessionID, error: errorSignature(error) })
        if (isWorkFlowResolutionError(error)) {
          failWakeResolution(resolutionContext, sessionID, expected, error, "flow")
          return undefined
        }
        if (!fallbackFlow) return undefined
        return mode === "arm" ? applyFlowFallback(sessions.get(sessionID), fallbackFlow) : fallbackFlow
      }
    })()
    const tracked: FlowResolution = {
      generation,
      promise: resolution
        .then((resolved) => {
          if ((armGenerations.get(sessionID) ?? 0) !== generation || flowResolutions.get(sessionID) !== tracked) return
          const current = sessions.get(sessionID)
          if (!current) {
            clearResolution()
            return
          }
          if (!resolved) {
            failResolution()
            return
          }
          current.flow = resolved
          flowPending.delete(sessionID)
          flowUnresolved.delete(sessionID)
          void saveState(sessionID, current)
          flushReports(sessionID)
        })
        .catch((error) => {
          if ((armGenerations.get(sessionID) ?? 0) !== generation || flowResolutions.get(sessionID) !== tracked) return
          if (!sessions.has(sessionID)) {
            clearResolution()
            return
          }
          failResolution()
          log.warn("goal work-loop flow resolution failed", { sessionID, error: errorSignature(error) })
        }),
    }
    flowResolutions.set(sessionID, tracked)
    void tracked.promise.then(() => {
      if (flowResolutions.get(sessionID) === tracked) flowResolutions.delete(sessionID)
    })
    return tracked.promise
  }
}

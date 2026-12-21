import { errorSignature } from "../../core/errors/index.ts"
import type { WorkFlow, WorkFlowBelt } from "./work-flow.ts"
import { isWorkFlowResolutionError } from "./work-flow-resolve.ts"
import { applyFlowFallback } from "./work-report.ts"
import { isReaFlow } from "./rea-permissions.ts"
import { failWakeResolution, type ResolvedWorkFlow, type WakeResolutionContext, type WakeResolvers } from "./work-watcher-resolve.ts"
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
  readonly fallbackFlow: WorkFlow | undefined
  readonly resolveFlowDetails: WakeResolvers["resolveFlowDetails"]
  readonly resolveBelt: WakeResolvers["resolveBelt"]
  readonly resolutionContext: WakeResolutionContext<WorkWatchState>
  readonly saveState: (sessionID: string, state: WorkWatchState) => Promise<void>
  readonly flushReports: (sessionID: string) => void
  readonly log: WatcherLog
}

/** Owns generation-scoped flow/belt resolution and its pending/unresolved state transitions. */
export function createWorkFlowResolver(deps: WorkFlowResolverDeps): ResolveFlowForSession {
  const { sessions, flowPending, flowUnresolved, flowResolutions, armGenerations, fallbackFlow, resolveFlowDetails, resolveBelt, resolutionContext, saveState, flushReports, log } = deps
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
    const resolution = (async (): Promise<WorkFlowBelt | undefined> => {
      let resolved: ResolvedWorkFlow | undefined
      try {
        if (mode === "restore" && expected.flow && !isReaFlow(expected.flow)) {
          resolved = { flow: expected.flow, overridden: expected.flowFallback?.to === expected.flow }
        } else {
          resolved = await resolveFlowDetails(sessionID, { applyOverride: false, failureMode: mode, fallbackFlow: fallbackFlow ?? null }) ?? undefined
          if (!resolved) return undefined
        }
      } catch (error) {
        if (!isWorkFlowResolutionError(error)) throw error
        failWakeResolution(resolutionContext, sessionID, expected, error, "flow")
        return undefined
      }
      if (sessions.get(sessionID) !== expected) return undefined
      // Apply a runtime fallback only to the arm that requested this resolution. The async
      // flow read may have outlived a re-arm; mutating the newer state here would erase its
      // fresh fallback before the generation check discards the old result.
      const selected = mode === "arm" || expected.flowFallback?.fromKey === "research-first"
        ? applyFlowFallback(expected, resolved.flow)
        : resolved.flow
      try {
        const belt = await resolveBelt(sessionID, selected, selected !== resolved.flow || resolved.overridden)
        return { flow: selected, belt }
      } catch (error) {
        if (!isWorkFlowResolutionError(error)) throw error
        failWakeResolution(resolutionContext, sessionID, expected, error, "belt")
        return undefined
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
          if (current !== expected) return
          if (!resolved) {
            failResolution()
            return
          }
          current.flow = resolved.flow
          current.beltLength = resolved.belt.length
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
          if (sessions.get(sessionID) !== expected) return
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

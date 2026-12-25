/**
 * Wake-time resolution for the work watcher, extracted so `work-watcher.ts` stays under the
 * source-size cap: the belt, the handoff presence and the flow a wake runs under are all
 * resolved per session at arm/wake time (armed state is one store shared by every plugin
 * instance, so the instance that ticks may run in another project, and a config change
 * mid-loop is picked up at the next wake). Transient reads fail soft and log once per failure
 * site; wake resolution reuses the session's effective flow instead of the static fallback.
 * Invalid flow configuration fails closed so a pentest session cannot silently continue under maintain.
 */
import { errorSignature } from "../../core/errors/index.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import type { BeltStep } from "./work-belt.ts"
import type { WorkFlow, WorkFlowBelt } from "./work-flow.ts"
import { isWorkFlowResolutionError } from "./work-flow-resolve.ts"

export type WakeResolutionKind = "flow" | "belt"

export interface ResolvedWorkFlow {
  readonly flow: WorkFlow
  readonly overridden: boolean
}

export interface FlowDetailsOptions {
  readonly applyOverride?: boolean
  readonly failureMode?: "arm" | "restore" | "wake"
  /** Null explicitly disables fallback for arm/restore resolution. */
  readonly fallbackFlow?: WorkFlow | null
  /** Wake-only: let the caller reuse its effective flow after a transient or empty read. */
  readonly preserveFlowOnFailure?: boolean
}

interface WakeFlowState {
  readonly flow?: WorkFlow
  readonly flowFallback?: { readonly to: WorkFlow }
}

export interface WakeResolutionContext<State> {
  readonly current: (sessionID: string) => State | undefined
  readonly park: (sessionID: string, state: State, untilMs: number, message: string, title: string) => void
  readonly now: () => number
  readonly retryAfterMs: number
}

export function failWakeResolution<State>(
  context: WakeResolutionContext<State>,
  sessionID: string,
  expected: State,
  error: unknown,
  kind: WakeResolutionKind,
): void {
  if (context.current(sessionID) !== expected) return
  const signature = errorSignature(error)
  context.park(
    sessionID,
    expected,
    context.now() + context.retryAfterMs,
    `Could not resolve the session ${kind}: ${signature}. The loop stays armed and retries in 15 minutes; fix the project configuration.`,
    "Work loop resolution failed",
  )
}

export interface WakeResolveDeps {
  /** Maintain-flow instance belt fallback; pentest always keeps its own default belt. */
  readonly belt: readonly BeltStep[] | undefined
  /** Per-session belt resolution with the resolved flow; absent keeps the flow-appropriate fallback. */
  readonly beltFor: ((sessionID: string, flow?: WorkFlow) => Promise<readonly BeltStep[] | undefined>) | undefined
  /** Static flow fallback when no `flowFor` is wired; absent keeps maintain. */
  readonly flow: WorkFlow | undefined
  /** Per-session flow resolution at arm/wake time; absent keeps `flow`. */
  readonly flowFor: ((sessionID: string) => Promise<WorkFlow | undefined>) | undefined
  /** Explicit runtime override after a blocked report; absent keeps normal resolution. */
  readonly flowOverride?: (sessionID: string, resolved: WorkFlow) => WorkFlow
  /** Handoff-note presence at wake build; absent keeps the lookup instruction. */
  readonly handoffPendingFor: ((sessionID: string) => Promise<boolean | undefined>) | undefined
  /** Recorded tool-error/warning digest for the wake; absent keeps the wake text unchanged. */
  readonly issuesFor?: ((sessionID: string) => Promise<string | undefined>) | undefined
  /** Race one host probe against the watcher's bound; a timeout rejects like a failure. */
  readonly bounded: <T>(probe: Promise<T>) => Promise<T>
  readonly log: { warn: (message: string, fields?: Record<string, unknown>) => void }
}

export interface WakeResolvers {
  /** The belt this session's wake must use, with no cross-flow fallback for pentest. */
  readonly resolveBelt: (sessionID: string, flow: WorkFlow, overridden?: boolean) => Promise<readonly BeltStep[]>
  /** Flow resolution with whether a runtime fallback supplied the selected flow. */
  readonly resolveFlowDetails: (sessionID: string, options?: FlowDetailsOptions) => Promise<ResolvedWorkFlow | undefined>
  /** Handoff-note presence for the wake recap; a failed read stays unknown. */
  readonly resolveHandoff: (sessionID: string) => Promise<boolean | undefined>
  /** Bounded issue-log digest for the wake; a failed read stays absent. */
  readonly resolveIssues: (sessionID: string) => Promise<string | undefined>
  /** The flow this session currently resolves to; invalid configuration rejects instead of falling back. */
  readonly resolveFlow: (sessionID: string) => Promise<WorkFlow>
  /** Forget a runtime override when its session arm is removed. */
  readonly clearFlowOverride: (sessionID: string) => void
  /** Resolve flow and belt together, stopping on stale arms or invalid config. */
  readonly resolveWake: <State>(
    sessionID: string,
    expected: State,
    context: WakeResolutionContext<State>,
  ) => Promise<WorkFlowBelt | undefined>
}

export function createWakeResolvers(deps: WakeResolveDeps): WakeResolvers {
  const fallbackFlow = deps.flow ?? maintainFlow
  const overriddenFlows = new Set<string>()
  const applyFlowOverride = (sessionID: string, resolved: WorkFlow): WorkFlow => {
    const overridden = deps.flowOverride?.(sessionID, resolved) ?? resolved
    if (overridden !== resolved) overriddenFlows.add(sessionID)
    else overriddenFlows.delete(sessionID)
    return overridden
  }
  const clearFlowOverride = (sessionID: string): void => {
    overriddenFlows.delete(sessionID)
  }
  const resolveFlowDetails = async (sessionID: string, options: FlowDetailsOptions = {}): Promise<ResolvedWorkFlow | undefined> => {
    const applyOverride = options.applyOverride ?? true
    const failureMode = options.failureMode ?? "wake"
    const fallback = options.fallbackFlow === null ? undefined : options.fallbackFlow ?? fallbackFlow
    const select = (resolved: WorkFlow | undefined): ResolvedWorkFlow | undefined => {
      if (!resolved) return undefined
      const selected = applyOverride ? applyFlowOverride(sessionID, resolved) : resolved
      return { flow: selected, overridden: applyOverride && selected !== resolved }
    }
    if (!deps.flowFor) return select(fallback)
    let readingFlow = true
    try {
      const resolved = await deps.bounded(deps.flowFor(sessionID))
      readingFlow = false
      if (!resolved && options.preserveFlowOnFailure) return undefined
      return select(resolved ?? fallback)
    } catch (error) {
      const message = failureMode === "restore" ? "goal work-loop flow restore failed" : "goal work-loop flow resolve failed"
      deps.log.warn(message, { sessionID, error: errorSignature(error) })
      if (isWorkFlowResolutionError(error)) throw error
      if (options.preserveFlowOnFailure && readingFlow) return undefined
      return select(fallback)
    }
  }
  const resolveFlow = async (sessionID: string): Promise<WorkFlow> => (await resolveFlowDetails(sessionID))?.flow ?? maintainFlow
  const resolveBelt = async (sessionID: string, flow: WorkFlow, overridden = overriddenFlows.has(sessionID)): Promise<readonly BeltStep[]> => {
    // A runtime maintain fallback must resolve the session project's maintain belt. The
    // instance belt is only a compatibility fallback for an ordinary maintain wake.
    const fallback = flow === maintainFlow
      ? overridden ? flow.defaultBelt : deps.belt ?? flow.defaultBelt
      : flow.defaultBelt
    if (!deps.beltFor) return fallback
    try {
      return (await deps.bounded(deps.beltFor(sessionID, flow))) ?? fallback
    } catch (error) {
      deps.log.warn("goal work-loop belt resolve failed", { sessionID, error: errorSignature(error) })
      // Only invalid configuration is fail-closed. A plain transient belt read failure uses
      // the flow-appropriate fallback instead of parking the wake for fifteen minutes.
      if (isWorkFlowResolutionError(error)) throw error
      return fallback
    }
  }
  const resolveWake = async <State>(
    sessionID: string,
    expected: State,
    context: WakeResolutionContext<State>,
  ): Promise<WorkFlowBelt | undefined> => {
    let resolved: ResolvedWorkFlow | undefined
    try {
      resolved = await resolveFlowDetails(sessionID, { preserveFlowOnFailure: true })
    } catch (error) {
      failWakeResolution(context, sessionID, expected, error, "flow")
      return undefined
    }
    if (context.current(sessionID) !== expected) return undefined
    const flowState = expected as State & WakeFlowState
    const currentFlow = flowState.flowFallback?.to ?? flowState.flow ?? fallbackFlow
    const wakeFlow = resolved?.flow ?? currentFlow
    const overridden = resolved?.overridden ?? (flowState.flowFallback?.to === wakeFlow)
    let belt: readonly BeltStep[]
    try {
      belt = await resolveBelt(sessionID, wakeFlow, overridden)
    } catch (error) {
      failWakeResolution(context, sessionID, expected, error, "belt")
      return undefined
    }
    if (context.current(sessionID) !== expected) return undefined
    return { flow: wakeFlow, belt }
  }
  const resolveHandoff = async (sessionID: string): Promise<boolean | undefined> => {
    if (!deps.handoffPendingFor) return undefined
    try { return await deps.bounded(deps.handoffPendingFor(sessionID)) } catch (error) {
      deps.log.warn("goal work-loop handoff resolve failed", { sessionID, error: errorSignature(error) })
      return undefined
    }
  }
  const resolveIssues = async (sessionID: string): Promise<string | undefined> => {
    if (!deps.issuesFor) return undefined
    try { return await deps.bounded(deps.issuesFor(sessionID)) } catch (error) {
      deps.log.warn("goal work-loop issues resolve failed", { sessionID, error: errorSignature(error) })
      return undefined
    }
  }
  return { resolveBelt, resolveFlowDetails, resolveHandoff, resolveIssues, resolveFlow, resolveWake, clearFlowOverride }
}

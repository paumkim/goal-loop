/**
 * Wake-time resolution for the work watcher, extracted so `work-watcher.ts` stays under the
 * source-size cap: the belt, the handoff presence and the flow a wake runs under are all
 * resolved per session at arm/wake time (armed state is one store shared by every plugin
 * instance, so the instance that ticks may run in another project, and a config change
 * mid-loop is picked up at the next wake). Every resolver fails soft to its static fallback
 * and logs once per failure site, exactly as the inline versions in the watcher did.
 */
import { errorSignature } from "../../core/errors/index.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import type { BeltStep } from "./work-belt.ts"
import type { WorkFlow } from "./work-flow.ts"

export interface WakeResolveDeps {
  /** Instance belt fallback; absent keeps the resolved flow's default belt. */
  readonly belt: readonly BeltStep[] | undefined
  /** Per-session belt resolution; absent keeps `belt`. */
  readonly beltFor: ((sessionID: string) => Promise<readonly BeltStep[] | undefined>) | undefined
  /** Static flow fallback when no `flowFor` is wired; absent keeps maintain. */
  readonly flow: WorkFlow | undefined
  /** Per-session flow resolution at arm/wake time; absent keeps `flow`. */
  readonly flowFor: ((sessionID: string) => Promise<WorkFlow | undefined>) | undefined
  /** Handoff-note presence at wake build; absent keeps the lookup instruction. */
  readonly handoffPendingFor: ((sessionID: string) => Promise<boolean | undefined>) | undefined
  /** Race one host probe against the watcher's bound; a timeout rejects like a failure. */
  readonly bounded: <T>(probe: Promise<T>) => Promise<T>
  readonly log: { warn: (message: string, fields?: Record<string, unknown>) => void }
}

export interface WakeResolvers {
  /** The belt this session's wake must use, falling back to `belt`/the flow's default belt. */
  readonly resolveBelt: (sessionID: string, flow: WorkFlow) => Promise<readonly BeltStep[]>
  /** Handoff-note presence for the wake recap; a failed read stays unknown. */
  readonly resolveHandoff: (sessionID: string) => Promise<boolean | undefined>
  /** The flow this session currently resolves to; a failed read keeps the static fallback. */
  readonly resolveFlow: (sessionID: string) => Promise<WorkFlow>
}

export function createWakeResolvers(deps: WakeResolveDeps): WakeResolvers {
  const fallbackFlow = deps.flow ?? maintainFlow
  const resolveFlow = async (sessionID: string): Promise<WorkFlow> => {
    if (!deps.flowFor) return fallbackFlow
    try {
      return (await deps.bounded(deps.flowFor(sessionID))) ?? fallbackFlow
    } catch (error) {
      deps.log.warn("goal work-loop flow resolve failed", { sessionID, error: errorSignature(error) })
      return fallbackFlow
    }
  }
  const resolveBelt = async (sessionID: string, flow: WorkFlow): Promise<readonly BeltStep[]> => {
    const fallback = deps.belt ?? flow.defaultBelt
    if (!deps.beltFor) return fallback
    try {
      return (await deps.bounded(deps.beltFor(sessionID))) ?? fallback
    } catch (error) {
      deps.log.warn("goal work-loop belt resolve failed", { sessionID, error: errorSignature(error) })
      return fallback
    }
  }
  const resolveHandoff = async (sessionID: string): Promise<boolean | undefined> => {
    if (!deps.handoffPendingFor) return undefined
    try { return await deps.bounded(deps.handoffPendingFor(sessionID)) } catch (error) {
      deps.log.warn("goal work-loop handoff resolve failed", { sessionID, error: errorSignature(error) })
      return undefined
    }
  }
  return { resolveBelt, resolveHandoff, resolveFlow }
}

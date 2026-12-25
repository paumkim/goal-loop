/**
 * The work-flow socket: the only surface a flow plugs into the work-loop chassis through.
 *
 * The chassis (the `work` dispatcher in `./work-directive.ts` and the idle watcher in
 * `./work-watcher.ts`) owns the generic mechanism — trigger parsing, per-session belt
 * resolution, the 1-minute idle gate, wake claiming/persistence and model health. A flow owns
 * the wording and the judgments that wording makes necessary: the recap/texts a cycle is
 * handed, the belt candidates an empty cycle rotates through, and the done predicate that
 * recognizes an exhausted report. This interface is exactly the set of hooks the dispatcher
 * and watcher consume from a flow today (plus the belt candidate provider the composition
 * root uses to build the per-session `beltFor`); nothing else is plugged in.
 *
 * There is deliberately no registry or selection here: the composition root resolves the
 * flow per session project (maintain by default, or the flow selected by the project's
 * coordinator runtime config — see `./work-flow-resolve.ts`) and injects that resolution into the
 * chassis deps as `flowFor`, and the chassis falls back to the maintain default when a
 * direct caller injects no flow at all. Selection changed only the composition root's
 * resolution; this socket's signatures did not grow with the second flow.
 */
import type { BeltStep } from "./work-belt.ts"

/** The exact flow and belt resolved for one work cycle. */
export interface WorkFlowBelt {
  readonly flow: WorkFlow
  readonly belt: readonly BeltStep[]
}

/** One self-contained work flow behind the socket: texts, belt candidates and the done predicate. */
export interface WorkFlow {
  /** The bounded reset recap a cycle is handed (must fit the `goal_reset_context` cap). */
  readonly workRecap: (
    stepIndex?: number,
    belt?: readonly BeltStep[],
    handoffPending?: boolean,
    options?: { readonly firstWork?: boolean },
  ) => string
  /** The rewritten prompt for a manual `work` start (and the agent-mediated watcher fallback). */
  readonly workStartText: (
    sessionID: string,
    options?: {
      readonly legacyCleanup?: boolean
      readonly stepIndex?: number
      readonly belt?: readonly BeltStep[]
      readonly handoffPending?: boolean
      readonly firstWork?: boolean
    },
  ) => string
  /** The post-reset wake prompt after a cycle produced a summary report. */
  readonly workWakeText: (
    sessionID: string,
    options?: { stepIndex?: number; belt?: readonly BeltStep[]; handoffPending?: boolean },
  ) => string
  /** The retry wake when no host reset is wired: continue the carried context, no reset. */
  readonly workRetryText: (
    sessionID: string,
    stepIndex?: number,
    belt?: readonly BeltStep[],
    handoffPending?: boolean,
  ) => string
  /** The post-reset retry wake when the plugin could reset cold but no report arrived. */
  readonly workRetryWakeText: (
    sessionID: string,
    options?: { stepIndex?: number; belt?: readonly BeltStep[]; handoffPending?: boolean },
  ) => string
  /** The belt this flow offers the project at `projectRoot`: its candidates, proved present there. */
  readonly beltStepsFor: (projectRoot: string) => readonly BeltStep[]
  /** The flow's static default belt, kept when no project belt was resolved for a session. */
  readonly defaultBelt: readonly BeltStep[]
  /** True when a cycle's report says the hunt found nothing and claimed no lease (flow phrasing). */
  readonly isExhaustedWorkReport: (text: string | undefined) => boolean
  /** Whether the exhausted report just seen owes an immediate next-belt wake. */
  readonly exhaustedWakeDue: (streak: number, beltLength: number) => boolean
}

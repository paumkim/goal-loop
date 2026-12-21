/** Work-report handling kept out of the watcher so the chassis stays under its source cap. */
import { maintainFlow } from "./flows/maintain/index.ts"
import type { BeltStep } from "./work-belt.ts"
import type { WorkFlow } from "./work-flow.ts"
import { blockedReportReason, workFlowKey, workFlowReportKey } from "./work-flow-report.ts"
import { confirmModel, type WorkModelHealth } from "./work-model.ts"

export interface WorkModelNotice {
  readonly level: "info" | "warning"
  readonly title: string
  readonly message: string
}

export interface WorkReportState {
  /** A summary report has been captured since the last arm/wake. */
  reportSeen: boolean
  /** When the idle clock started; undefined while active. */
  idleSince: number | undefined
  /** Durable model health. */
  health: WorkModelHealth
  /** Consecutive exhausted-hunt reports; drives immediate next-belt wakes. */
  exhaustedStreak: number
  /** Consecutive blocked reports from the same flow; a successful cycle of that flow resets it. */
  blockedReportStreak: number
  /** Belt length resolved for the last arm/wake, used by the exhausted rule. */
  beltLength?: number
  /** Flow resolved for this session's last arm/wake. */
  flow?: WorkFlow
  /** One-cycle runtime fallback after a blocked report. */
  flowFallback?: { readonly fromKey: string; readonly to: WorkFlow }
  /** Bounded recent event turn keys handled for this arm; replayed keys are ignored. */
  recentReportKeys?: string[]
  /** Legacy single-key mirror, retained for records written before recent-key tracking. */
  lastReportKey?: string
}

export interface WorkReportDeps {
  readonly flow: WorkFlow
  readonly belt: readonly BeltStep[] | undefined
  readonly now: () => number
  readonly idleMs: number
  readonly notify: (notice: WorkModelNotice) => void
  readonly log: { warn: (message: string, fields?: Record<string, unknown>) => void }
  readonly onWiringError: () => void
}

/** Apply the one-cycle fallback only while normal resolution still names the blocked flow. */
export function applyFlowFallback(state: WorkReportState | undefined, resolved: WorkFlow): WorkFlow {
  const fallback = state?.flowFallback
  if (!state || !fallback) return resolved
  if (workFlowKey(resolved) !== fallback.fromKey) {
    // A config change away from the blocked flow cancels the runtime fallback.
    state.flowFallback = undefined
    return resolved
  }
  return fallback.to
}

/** Returns true when repeated blocks require disarming instead of another automatic wake. */
export function handleWorkReport(sessionID: string, state: WorkReportState, text: string | undefined, deps: WorkReportDeps): boolean {
  const reportFlow = state.flow ?? deps.flow
  const reportKey = workFlowReportKey(reportFlow)
  const blockReason = blockedReportReason(reportFlow, text)
  if (blockReason !== undefined && reportKey !== undefined) {
    state.blockedReportStreak += 1
    if (state.blockedReportStreak >= 2) {
      deps.notify({
        level: "warning",
        title: "REA wiring error",
        message: "REA wiring error: repeated blocked reports. User intervention required; work loop disarmed.",
      })
      deps.log.warn("goal work-loop REA wiring error", { sessionID, reason: blockReason })
      deps.onWiringError()
      return true
    }
    state.flowFallback = { fromKey: reportKey, to: maintainFlow }
    deps.notify({
      level: "warning",
      title: "REA blocked — maintain fallback",
      message: `REA blocked: ${blockReason}; falling back to maintain flow.`,
    })
    deps.log.warn("goal work-loop REA blocked; maintain fallback", { sessionID, reason: blockReason })
  } else if (reportKey !== undefined) {
    // A successful cycle of the blocked flow resets the repetition rule.
    state.blockedReportStreak = 0
    if (state.flowFallback?.fromKey === reportKey) state.flowFallback = undefined
  } else if (state.flowFallback && reportFlow === state.flowFallback.to) {
    // REA fallback is one cycle. Research-first stays in implementation until a fresh manual arm;
    // otherwise the next automatic wake would select research-first without activating its sandbox.
    if (state.flowFallback.fromKey !== "research-first") state.flowFallback = undefined
  }
  if (workFlowKey(reportFlow) === "research-first") {
    // The next wake is the implementation phase; until its report, retries stay on maintain.
    state.flowFallback = { fromKey: "research-first", to: maintainFlow }
  }
  state.reportSeen = true
  // A report is proof the model works: drop its mark and any park.
  state.health = confirmModel(state.health, state.health.pendingKey ?? state.health.strikeKey)
  // Each empty report owes the next belt step as soon as idle; a fresh report restarts the clock.
  const reportBelt = reportFlow === maintainFlow ? deps.belt ?? reportFlow.defaultBelt : reportFlow.defaultBelt
  const reportBeltLength = state.beltLength ?? reportBelt.length
  state.exhaustedStreak = reportFlow.isExhaustedWorkReport(text) ? state.exhaustedStreak + 1 : 0
  state.idleSince = reportFlow.exhaustedWakeDue(state.exhaustedStreak, reportBeltLength) ? deps.now() - deps.idleMs : deps.now()
  return false
}

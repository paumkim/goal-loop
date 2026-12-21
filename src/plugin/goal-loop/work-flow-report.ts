/**
 * Optional report contract for flows that can refuse a cycle at runtime.
 * Kept separate from `WorkFlow` so the existing socket key set stays stable.
 */
import { maintainFlow } from "./flows/maintain/index.ts"
import { researchFirstFlow } from "./flows/research-first/index.ts"
import { reaFlow } from "./flows/rea/index.ts"
import type { WorkFlow } from "./work-flow.ts"

export interface WorkFlowReportHook {
  /** Stable identity used to keep a runtime fallback on the flow that produced the block. */
  readonly reportFlowKey: string
  /** Canonical blocked-report reason, or undefined when the report is not blocked. */
  readonly blockedReportReason: (text: string | undefined) => string | undefined
}

export function isWorkFlowReportHook(flow: WorkFlow): flow is WorkFlow & WorkFlowReportHook {
  const candidate = flow as Partial<WorkFlowReportHook>
  return typeof candidate.reportFlowKey === "string" && typeof candidate.blockedReportReason === "function"
}

export function blockedReportReason(flow: WorkFlow, text: string | undefined): string | undefined {
  return isWorkFlowReportHook(flow) ? flow.blockedReportReason(text) : undefined
}

export function workFlowReportKey(flow: WorkFlow): string | undefined {
  return isWorkFlowReportHook(flow) ? flow.reportFlowKey : undefined
}

/** Stable durable identity for flows that can be restored without their session project. */
export function workFlowKey(flow: WorkFlow): string | undefined {
  if (flow === maintainFlow) return "maintain"
  if (flow === researchFirstFlow) return "research-first"
  const reportKey = workFlowReportKey(flow)
  return reportKey ? reportKey : undefined
}

/** Restore the singleton flows whose identity is durable across a plugin reload. */
export function workFlowFromKey(key: string): WorkFlow | undefined {
  if (key === "maintain") return maintainFlow
  if (key === "research-first") return researchFirstFlow
  if (key === "rea") return reaFlow
  return undefined
}

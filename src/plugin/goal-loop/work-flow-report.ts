/**
 * Optional report contract for flows that can refuse a cycle at runtime.
 * Kept separate from `WorkFlow` so the existing socket key set stays stable.
 */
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

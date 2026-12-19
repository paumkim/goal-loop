/** The opt-in REA flow: read-only static analysis with an explicit blocked-report hook. */
import type { BeltStep } from "../../work-belt.ts"
import type { WorkFlow } from "../../work-flow.ts"
import type { WorkFlowReportHook } from "../../work-flow-report.ts"
import { exhaustedWakeDue, isExhaustedReaReport, reaBlockedReportReason } from "./done.ts"
import { reaWorkRecap, reaWorkRetryText, reaWorkRetryWakeText, reaWorkStartText, reaWorkWakeText } from "./texts.ts"

const reaDefaultBelt: readonly BeltStep[] = []

export const reaFlow: WorkFlow & WorkFlowReportHook = {
  workRecap: reaWorkRecap,
  workStartText: reaWorkStartText,
  workWakeText: reaWorkWakeText,
  workRetryText: reaWorkRetryText,
  workRetryWakeText: reaWorkRetryWakeText,
  beltStepsFor: () => reaDefaultBelt,
  defaultBelt: reaDefaultBelt,
  isExhaustedWorkReport: isExhaustedReaReport,
  exhaustedWakeDue,
  reportFlowKey: "rea",
  blockedReportReason: reaBlockedReportReason,
}

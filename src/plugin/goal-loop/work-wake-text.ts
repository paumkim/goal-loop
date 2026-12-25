/** Wake prompt assembly: flow-owned base text plus the automatic issue-log digest block. */
import { errorSignature } from "../../core/errors/index.ts"
import type { BeltStep } from "./work-belt.ts"
import type { WorkFlow } from "./work-flow.ts"
export interface WorkWakePromptInput {
  readonly flow: WorkFlow
  readonly sessionID: string
  readonly hasReport: boolean
  readonly reset: boolean
  readonly stepIndex: number
  readonly belt: readonly BeltStep[]
  readonly handoffPending: boolean | undefined
  readonly issues: string | undefined
}
/** Build the wake prompt; the issue block rides outside the reset recap to keep its 10-line/900-char cap. */
export function workWakePrompt(input: WorkWakePromptInput): string {
  const { flow, sessionID, hasReport, reset, stepIndex, belt, handoffPending, issues } = input
  const baseText = hasReport
    ? reset
      ? flow.workWakeText(sessionID, { stepIndex, belt, handoffPending })
      : flow.workStartText(sessionID, { legacyCleanup: false, stepIndex, belt, handoffPending })
    : reset
      ? flow.workRetryWakeText(sessionID, { stepIndex, belt, handoffPending })
      : flow.workRetryText(sessionID, stepIndex, belt, handoffPending)
  return issues === undefined
    ? baseText
    : `${baseText}\n\nISSUES recorded since the last wake (fix them or file a backlog item with evidence; do not repeat):\n${issues}`
}
/** Drop the issues a delivered wake carried; a failed send never reaches this, so its retry keeps them. */
export async function consumeWakeIssues(
  sessionID: string,
  issues: string | undefined,
  consume: ((sessionID: string) => void | Promise<void>) | undefined,
  log: { warn: (message: string, fields?: Record<string, unknown>) => void },
): Promise<void> {
  if (issues === undefined || !consume) return
  try {
    await consume(sessionID)
  } catch (error) {
    log.warn("goal work-loop issues consume failed", { sessionID, error: errorSignature(error) })
  }
}

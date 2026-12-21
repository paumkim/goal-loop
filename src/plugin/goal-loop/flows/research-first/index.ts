/** Research-first work flow: research starts read-only; the normal report wake resumes maintain. */
import { WORK_RETRY_WAKE_PREFIX } from "../../../../core/prompts/shared.ts"
import { researchFirstText } from "../../research-prompt.ts"
import type { WorkFlow } from "../../work-flow.ts"
import { maintainFlow } from "../maintain/index.ts"

const researchRetryText = (): string =>
  `${WORK_RETRY_WAKE_PREFIX} Continue the research-first cycle in this turn. ${researchFirstText()}`

const RESEARCH_IMPLEMENTATION_REPORT =
  "Open research backlog items go first; after verified landing mark the item done with evidence."
const withResearchImplementationReport = (text: string): string => `${text}\n${RESEARCH_IMPLEMENTATION_REPORT}`

const researchStartText: WorkFlow["workStartText"] = (sessionID, options = {}) =>
  options.legacyCleanup === false
    ? withResearchImplementationReport(maintainFlow.workStartText(sessionID, options))
    : researchFirstText()

const researchRetryWakeText: WorkFlow["workRetryWakeText"] = (_sessionID, options) => {
  // A retry wake on this flow means the research turn produced no report: it stays read-only
  // research. Appending the research text to maintain's implementation orders (claim, land,
  // belt shell steps the sandbox strips anyway) gave the agent two contradictory contracts.
  const recap = maintainFlow.workRecap(options?.stepIndex ?? 0, options?.belt, options?.handoffPending)
  return `${WORK_RETRY_WAKE_PREFIX} retry: the research turn went idle without a report and your context was just reset cold. Continue the research-first cycle read-only in this turn; re-derive it from the recap and the tree, never from memory:\n---\n${recap}\n---\n${researchFirstText()}`
}

export const researchFirstFlow: WorkFlow = {
  ...maintainFlow,
  workStartText: researchStartText,
  workRetryText: researchRetryText,
  workRetryWakeText: researchRetryWakeText,
}

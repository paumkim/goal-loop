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

const researchRetryWakeText: WorkFlow["workRetryWakeText"] = (sessionID, options) =>
  `${maintainFlow.workRetryWakeText(sessionID, options)}\n${researchFirstText()}`

export const researchFirstFlow: WorkFlow = {
  ...maintainFlow,
  workStartText: researchStartText,
  workRetryText: researchRetryText,
  workRetryWakeText: researchRetryWakeText,
}

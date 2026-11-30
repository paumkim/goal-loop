/**
 * Thin facade kept so existing imports keep working. The evaluator agent identity and verdict
 * helpers now live in `src/agents/evaluator.ts`.
 */
export {
  EVALUATOR_REPORT_TEMPLATE,
  EVALUATOR_AGENT_ID,
  EVALUATOR_AGENT_TITLE,
  isSubagentReport,
  isEvaluatorReport,
  echoedCondition,
  AUTHORITATIVE_VERDICT_KEY,
  echoMatches,
  verdictFromNativeReport,
  EVALUATOR_SYSTEM_PROMPT,
} from "../../agents/evaluator.ts"
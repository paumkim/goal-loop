/**
 * Thin facade kept so existing imports keep working. The evaluator's rubric and request builders
 * now live in `src/agents/prompts/evaluator.ts`.
 */
export {
  systemReminder,
  nativeEvaluationRequest,
  evaluateInSession,
  evaluateIndependently,
  isGoalEvaluationMessage,
  stripGoalEvaluations,
} from "../../agents/prompts/evaluator.ts"
export type { EvaluationFacts } from "../../agents/prompts/evaluator.ts"
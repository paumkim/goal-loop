/**
 * Thin facade kept so existing imports keep working. The arm-time planner role lives in
 * `src/agents/planner.ts`. There is no planner agent: planning runs on the Evaluator child and
 * `PLAN_COMPLETION_KIND` marks it as a plan generation, not an evaluator completion.
 */
export {
  PLAN_COMPLETION_KIND,
  PLANNED_CONDITION_MAX_CHARS,
  PLAN_SKIP_MAX_CHARS,
  PLANNER_SYSTEM_PROMPT,
  planGoalRequest,
  parsePlanReply,
  needsDistillation,
  provenanceLine,
} from "../../agents/planner.ts"
export type { PlannedGoal } from "../../agents/planner.ts"

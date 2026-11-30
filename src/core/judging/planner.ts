/**
 * Thin facade kept so existing imports keep working. The arm-time planner now lives in
 * `src/agents/planner.ts`.
 */
export {
  PLANNER_AGENT_ID,
  PLANNER_AGENT_TITLE,
  PLANNED_CONDITION_MAX_CHARS,
  PLAN_SKIP_MAX_CHARS,
  PLANNER_SYSTEM_PROMPT,
  planGoalRequest,
  parsePlanReply,
  needsDistillation,
  provenanceLine,
} from "../../agents/planner.ts"
export type { PlannedGoal } from "../../agents/planner.ts"
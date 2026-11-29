/** `/goal` command surface. Single-goal behavior lives here and nowhere in the `/goal-loop` folder. */
import type { CommandDeps, CommandExecuteArgs } from "../commands/shared.ts"
import { executeArming } from "../commands/shared.ts"

export const GOAL_DESCRIPTION = "keep working until a condition is met"

export async function executeGoalCommand(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  // A single goal: no bare-update branch and no post-met planner. The loop flag is the only difference
  // at the shared arming step; the judge and the state machine are the same ones /goal-loop uses.
  await executeArming(args, deps, false)
}

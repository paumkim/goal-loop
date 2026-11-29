/** `/goal-loop` command surface. Loop-only behavior lives here and nowhere in the `/goal` folder. */
import type { CommandDeps, CommandExecuteArgs } from "../commands/shared.ts"
import { executeArming } from "../commands/shared.ts"

export const LOOP_DESCRIPTION = "keep working toward an objective; bare /goal-loop checks for plugin updates; each achieved goal arms an improved one"

export async function executeGoalLoopCommand(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  // Bare /goal-loop is an update check (or status when auto-update is off), not an empty goal.
  if ((args.prompt.text ?? "").trim() === "") {
    await deps.handleBareLoop(args.sessionID)
    return
  }
  await executeArming(args, deps, true)
}

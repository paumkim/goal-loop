/**
 * Command registration facade. This file only registers names and delegates; command behavior lives in
 * `./goal/` for `/goal`, `./goal-loop/` for `/loop`, and `./commands/` for the shared kernel and
 * `/reset-context`. Edit one command's folder without touching the other's.
 */
import type { CommandDeps } from "./commands/shared.ts"
import { GOAL_DESCRIPTION, executeGoalCommand } from "./goal/command.ts"
import { LOOP_DESCRIPTION, executeGoalLoopCommand } from "./goal-loop/command.ts"
import { RESET_DESCRIPTION, executeResetContextCommand } from "./commands/reset-context.ts"

export type { CommandDeps } from "./commands/shared.ts"
export { createBareLoopHandler } from "./goal-loop/bare.ts"

export async function registerCommands(deps: CommandDeps): Promise<void> {
  const { ctx } = deps
  await ctx.command.transform((editor) => {
    const addCommand = (name: string, description: string, loop: boolean) =>
      editor.add({
        name,
        description,
        execute: (args) => loop
          ? executeGoalLoopCommand(args, deps)
          : executeGoalCommand(args, deps),
      })
    addCommand("goal", GOAL_DESCRIPTION, false)
    // /loop is the only loop command. It uses the same handler and machinery as
    // the retired /goal-loop name; no second registration is needed.
    addCommand("loop", LOOP_DESCRIPTION, true)

    editor.add({
      name: "reset-context",
      description: RESET_DESCRIPTION(),
      execute: (args) => executeResetContextCommand(args, deps),
    })
  })
}

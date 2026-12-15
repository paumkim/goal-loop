/**
 * Command registration facade. This file only registers names and delegates; command behavior lives in
 * `./goal/` for `/goal`, `./goal-loop/` for `/loop`, and `./commands/` for the shared kernel and
 * `/reset-context`. Edit one command's folder without touching the other's.
 *
 * `/goal` and `/loop` are retired in favor of OpenCode's native `/goal`: they are not registered by
 * default, so the host's own `/goal` keeps the name. The `legacyCommands` option (set only by the
 * plugin test harness) keeps the old surfaces reachable for the suites that still exercise the
 * machinery; it disappears with the machinery itself.
 */
import type { CommandDeps } from "./commands/shared.ts"
import { GOAL_DESCRIPTION, executeGoalCommand } from "./goal/command.ts"
import { LOOP_DESCRIPTION, executeGoalLoopCommand } from "./goal-loop/command.ts"
import { RESET_DESCRIPTION, executeResetContextCommand } from "./commands/reset-context.ts"

export type { CommandDeps } from "./commands/shared.ts"
export { createBareLoopHandler } from "./goal-loop/bare.ts"

/** The temporary test-only switch that keeps the retired command surfaces loadable. */
export const legacyCommandsEnabled = (deps: Pick<CommandDeps, "ctx">): boolean =>
  deps.ctx.options?.legacyCommands === true

export async function registerCommands(deps: CommandDeps): Promise<void> {
  const { ctx } = deps
  const legacy = legacyCommandsEnabled(deps)
  await ctx.command.transform((editor) => {
    if (legacy) {
      editor.add({ name: "goal", description: GOAL_DESCRIPTION, execute: (args) => executeGoalCommand(args, deps) })
      editor.add({ name: "loop", description: LOOP_DESCRIPTION, execute: (args) => executeGoalLoopCommand(args, deps) })
    }
    editor.add({
      name: "reset-context",
      description: RESET_DESCRIPTION(),
      execute: (args) => executeResetContextCommand(args, deps),
    })
  })
}

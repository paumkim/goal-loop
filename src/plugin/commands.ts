/**
 * Command registration facade. This file only registers names and delegates; command behavior lives in
 * `./commands/`. goal-loop does not register `/goal`: OpenCode ships its own native `/goal`,
 * so the host's own command keeps the name.
 */
import type { CommandDeps } from "./commands/shared.ts"
import { RESET_DESCRIPTION, executeResetContextCommand } from "./commands/reset-context.ts"
import { SANDBOX_DESCRIPTION, executeSandboxCommand } from "./commands/sandbox.ts"

export type { CommandDeps } from "./commands/shared.ts"

export async function registerCommands(deps: CommandDeps): Promise<void> {
  const { ctx } = deps
  await ctx.command.transform((editor) => {
    editor.add({
      name: "reset-context",
      description: RESET_DESCRIPTION(),
      execute: (args) => executeResetContextCommand(args, deps),
    })
    editor.add({
      name: "sandbox",
      description: SANDBOX_DESCRIPTION(),
      execute: (args) => executeSandboxCommand(args, deps),
    })
  })
}

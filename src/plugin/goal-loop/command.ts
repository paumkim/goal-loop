/** `/loop` command surface. The loop itself lives in `packages/loop`; this file only starts it. */
import { CLEAR_ALIASES } from "../../core/parse.ts"
import type { CommandDeps, CommandExecuteArgs } from "../commands/shared.ts"

export const LOOP_DESCRIPTION = "start a bounded queue-driven loop toward an objective; bare /loop checks for plugin updates"

export async function executeGoalLoopCommand(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  // Bare /loop is an update check (or status when auto-update is off), not an empty goal.
  if ((args.prompt.text ?? "").trim() === "") {
    await deps.handleBareLoop(args.sessionID)
    return
  }
  const objective = (args.prompt.text ?? "").trim()
  // Clear is a control word, never a loop objective — the registered command must agree with the raw path.
  if (CLEAR_ALIASES.has(objective.toLowerCase())) {
    deps.controller.clear(args.sessionID)
    deps.emit.notice({
      sessionID: args.sessionID,
      kind: "cleared",
      level: "info",
      title: "goal-loop",
      message: "Loop cleared — the queue loop is stopped.",
    })
    return
  }
  const { decision } = deps.startQueueLoop({
    sessionID: args.sessionID,
    objective,
    cwd: deps.ctx.location.directory,
    maxLoops: deps.config.maxLoops,
  })
  deps.emit.notice({
    sessionID: args.sessionID,
    kind: "loop",
    level: "info",
    title: "goal-loop",
    message: `Queue loop started — ${decision.reason}`,
  })
}

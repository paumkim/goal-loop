/** `/loop` command surface. The loop itself lives in `packages/loop`; this file only starts, stops and reports it. */
import { CLEAR_ALIASES } from "../../core/parse.ts"
import type { CommandDeps, CommandExecuteArgs } from "../commands/shared.ts"

export const LOOP_DESCRIPTION = "start a bounded queue-driven loop toward an objective; bare /loop checks for plugin updates"

export async function executeGoalLoopCommand(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  // Bare /loop is an update check (or status when auto-update is off), not an empty goal and not a start.
  if ((args.prompt.text ?? "").trim() === "") {
    await deps.handleBareLoop(args.sessionID)
    // Report the queue too when a loop is running, so "is my loop alive?" has one answer path.
    const queue = deps.queueStatus?.(args.sessionID)
    if (queue?.ok) {
      deps.emit.notice({
        sessionID: args.sessionID,
        kind: "loop",
        level: "info",
        title: "goal-loop",
        message: `Queue loop: ${queue.reason}`,
      })
    }
    return
  }
  const objective = (args.prompt.text ?? "").trim()
  // Clear is a control word, never a loop objective — the registered command must agree with the raw path.
  if (CLEAR_ALIASES.has(objective.toLowerCase())) {
    // Stop the queue loop too: controller.clear only clears /goal state, so an acknowledged clear left it dispatching.
    const stopped = deps.stopQueueLoop(args.sessionID, deps.ctx.location.directory)
    deps.controller.clear(args.sessionID)
    deps.emit.notice({
      sessionID: args.sessionID,
      kind: "cleared",
      level: "info",
      title: "goal-loop",
      message: stopped ? "Loop cleared — pending goals dropped and the queue loop is stopped." : "Loop cleared — no queue loop was running.",
    })
    return
  }
  // Enforce maxConditionChars like the raw path (it bypasses parseGoalCommand): code points, finite limits only.
  const objectiveChars = objective && Number.isFinite(deps.config.maxConditionChars) && deps.config.maxConditionChars < Number.MAX_SAFE_INTEGER ? [...objective].length : 0
  if (objectiveChars > deps.config.maxConditionChars) return deps.controller.noteConditionTooLong(args.sessionID, objectiveChars, deps.config.maxConditionChars)
  try {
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
  } catch (error) {
    // Never claim a start that threw: surface the real reason so a broken bridge is visible.
    deps.emit.notice({
      sessionID: args.sessionID,
      kind: "loop",
      level: "warning",
      title: "goal-loop",
      message: `Could not start the queue loop: ${error instanceof Error ? error.message : String(error)}`,
    })
  }
}
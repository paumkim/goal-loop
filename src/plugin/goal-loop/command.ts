/** `/loop` command surface. The loop itself lives in `packages/loop`; this file only starts, stops and reports it. */
import { CLEAR_ALIASES } from "../../core/parse.ts"
import { userFacingError } from "../../core/errors/user-facing.ts"
import type { CommandDeps, CommandExecuteArgs } from "../commands/shared.ts"

export const LOOP_DESCRIPTION = "start a bounded queue-driven loop toward an objective; bare /loop checks for plugin updates"

export async function executeGoalLoopCommand(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  // Bare /loop is an update check (or status when auto-update is off), not an empty goal and not a start.
  if ((args.prompt.text ?? "").trim() === "") {
    await deps.handleBareLoop(args.sessionID)
    // Report the queue too when a loop is running, so "is my loop alive?" has one answer path.
    const queue = deps.queueStatus?.(args.sessionID)
    if (queue?.ok) deps.emit.notice({ sessionID: args.sessionID, kind: "loop", level: "info", title: "goal-loop", message: `Queue loop: ${queue.reason}` })
    return
  }
  const objective = (args.prompt.text ?? "").trim()
  // A nested headless worker shares the owner's storage but does not own the loop: the raw path strips
  // its directive instead of starting/stopping anything. This command cannot rewrite the prompt, so it
  // refuses with a notice; bare /loop above stays read-only, like nested /goal control commands.
  if (deps.nestedHeadless) return deps.emit.notice({ sessionID: args.sessionID, kind: "loop", level: "info", title: "goal-loop", message: "Nested headless worker: loop commands are disabled; the live terminal owner controls the queue." })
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
      message: ["Loop cleared — no queue loop was running.", "Loop cleared — pending goals dropped and the queue loop is stopped."][Number(stopped)]!,
    })
    return
  }
  // Enforce maxConditionChars like the raw path (it bypasses parseGoalCommand): code points only.
  // `limit < MAX_SAFE_INTEGER` already excludes NaN/Infinity and an absent limit, so no finite check is needed.
  const objectiveChars = deps.config.maxConditionChars < Number.MAX_SAFE_INTEGER ? [...objective].length : 0
  if (objectiveChars > deps.config.maxConditionChars) {
    deps.controller.noteConditionTooLong(args.sessionID, objectiveChars, deps.config.maxConditionChars)
  } else {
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
      deps.emit.notice({ sessionID: args.sessionID, kind: "loop", level: "warning", title: "goal-loop", message: `Could not start the queue loop: ${userFacingError(error)}` })
    }
  }
}

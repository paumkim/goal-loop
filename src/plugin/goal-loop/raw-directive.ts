/**
 * Raw `/loop[-N|=N]` directive handling for the prompt hook. The directive starts the same queue-driven
 * loop as the registered command; it never arms the retired judge state machine.
 */
import { CLEAR_ALIASES, parseGoalLoopDirective } from "../../core/parse.ts"
import type { GoalConfig } from "../../core/foundation/config.ts"
import type { GoalController } from "../../runtime/controller.ts"
import type { QueueStartInput, QueueStartResult } from "./queue-adapter.ts"

export interface GoalLoopPromptEvent {
  readonly sessionID: string
  prompt: { text?: string }
}

export interface RawDirectiveDeps {
  readonly nestedHeadless: boolean
  readonly config: GoalConfig
  readonly controller: GoalController
  readonly handleBareLoop: (sessionID: string) => Promise<"update" | "status">
  readonly startQueueLoop: (input: QueueStartInput) => QueueStartResult
  readonly stopQueueLoop: (sessionID: string, cwd?: string) => boolean
  readonly ctx: { readonly location: { readonly directory: string } }
}

/** Returns true when the prompt was a goal-loop directive and has been fully handled (including the strip
 *  for nested headless children). False means "not a directive" and the caller runs its normal prompt path. */
export async function handleGoalLoopDirective(event: GoalLoopPromptEvent, deps: RawDirectiveDeps): Promise<boolean> {
  const { nestedHeadless, config, controller, handleBareLoop, startQueueLoop, stopQueueLoop, ctx } = deps
  const text = typeof event.prompt?.text === "string" ? event.prompt.text : ""
  const goalLoop = parseGoalLoopDirective(text)
  if (!goalLoop) return false

  const objective = goalLoop.objective
  // Clear is a control word on BOTH paths. Check it before the nested-headless strip: otherwise a nested
  // `/loop clear` was rewritten to the plain work text "clear" and the model treated it as a task.
  if (CLEAR_ALIASES.has(objective.toLowerCase())) {
    if (nestedHeadless) {
      // A nested worker shares the owner's storage but does not own the loop; strip and acknowledge only.
      event.prompt.text = "The loop clear directive was acknowledged; the loop owner controls the queue."
      return true
    }
    // Stop the queue loop itself, not just the /goal evaluator state.
    stopQueueLoop(event.sessionID, ctx.location.directory)
    controller.clear(event.sessionID)
    await controller.onUserPrompt(event.sessionID)
    event.prompt.text = "The goal loop was cleared; pending goals were dropped and the queue loop is stopped. Acknowledge briefly and do not set a new goal."
    return true
  }
  // A nested headless worker shares the goal owner's storage and directory. Arming here started a
  // second evaluator on the same work, whose different judge prefix and digest could disagree with
  // the live terminal's verdict. Strip the directive into plain work text and leave the verdict to
  // the owner: what this child reports back is still judged there.
  if (nestedHeadless) {
    event.prompt.text = objective
    return true
  }
  // The raw-prompt path bypasses parseGoalCommand, so enforce the configured condition limit here too.
  // Count code points, not UTF-16 units, matching parseGoalCommand: astral characters must not count double.
  const finiteLimit =
    Number.isFinite(config.maxConditionChars) && config.maxConditionChars < Number.MAX_SAFE_INTEGER
  // Count once, and only when a finite limit exists: the unlimited default must not allocate a
  // code-point array for a large pasted objective. Count code points so astral characters match
  // parseGoalCommand's rule.
  const objectiveChars = objective !== "" && finiteLimit ? [...objective].length : 0
  if (objectiveChars > config.maxConditionChars) {
    controller.noteConditionTooLong(event.sessionID, objectiveChars, config.maxConditionChars)
    await controller.onUserPrompt(event.sessionID)
    return true
  }
  if (objective === "") {
    // Bare directive (/loop, /loop-<N> with no objective): update check (or status when off).
    if (goalLoop.invalidCount !== undefined) controller.noteInvalidLoopCount(event.sessionID, goalLoop.invalidCount)
    const action = await handleBareLoop(event.sessionID)
    await controller.onUserPrompt(event.sessionID)
    event.prompt.text = action === "update"
      ? "A goal-loop update check was requested; acknowledge briefly and do not set a goal."
      : "Show the current goal loop status."
    return true
  }
  const maxLoops = goalLoop.maxLoops ?? config.maxLoops
  if (goalLoop.invalidCount !== undefined) controller.noteInvalidLoopCount(event.sessionID, goalLoop.invalidCount)
  // Both admission paths now start the same bounded queue loop. The raw directive is stripped from the prompt:
  // the engine dispatches goal 1 itself with `delivery: "queue"`, so this turn only acknowledges the start.
  try {
    const { decision } = startQueueLoop({
      sessionID: event.sessionID,
      objective,
      cwd: ctx.location.directory,
      maxLoops,
    })
    event.prompt.text = `Queue loop started for: ${objective}. Work the queued goal when it arrives. (${decision.reason})`
  } catch (error) {
    // A throwing bridge used to leave the queue reset with no dispatch and no message. Report it instead.
    event.prompt.text = `Could not start the queue loop: ${error instanceof Error ? error.message : String(error)}`
  }
  return true
}

/**
 * Raw `/goal-loop[-N|=N]` directive handling for the prompt hook. Moved out of the shared hooks file so
 * the loop's raw-prompt path is owned by the loop command; a change here cannot reach `/goal`.
 */
import { CLEAR_ALIASES, parseGoalLoopDirective } from "../../core/parse.ts"
import type { GoalConfig } from "../../core/config.ts"
import type { GoalController } from "../../runtime/controller.ts"
import type { ArmInput } from "../../harness.ts"

export interface GoalLoopPromptEvent {
  readonly sessionID: string
  prompt: { text?: string }
}

export interface RawDirectiveDeps {
  readonly nestedHeadless: boolean
  readonly config: GoalConfig
  readonly controller: GoalController
  readonly handleBareLoop: (sessionID: string) => Promise<"update" | "status">
  readonly arm: (input: ArmInput) => Promise<{ text: string; status: string }>
}

/** Returns true when the prompt was a goal-loop directive and has been fully handled (including the strip
 *  for nested headless children). False means "not a directive" and the caller runs its normal prompt path. */
export async function handleGoalLoopDirective(event: GoalLoopPromptEvent, deps: RawDirectiveDeps): Promise<boolean> {
  const { nestedHeadless, config, controller, handleBareLoop, arm } = deps
  const text = typeof event.prompt?.text === "string" ? event.prompt.text : ""
  const goalLoop = parseGoalLoopDirective(text)
  if (!goalLoop) return false

  const objective = goalLoop.objective
  // A nested headless worker shares the goal owner's storage and directory. Arming here started a
  // second evaluator on the same work, whose different judge prefix and digest could disagree with
  // the live terminal's verdict. Strip the directive into plain work text and leave the verdict to
  // the owner: what this child reports back is still judged there.
  if (nestedHeadless) {
    event.prompt.text = objective
    return true
  }
  // A registered-command invocation classifies `clear|stop|...` through parseGoalCommand, but a raw
  // `/goal-loop[-N] clear` line reaches this hook directly. Without the same guard it armed a loop whose
  // objective was "clear" instead of ending the loop (docs/install.html).
  if (CLEAR_ALIASES.has(objective.toLowerCase())) {
    controller.clear(event.sessionID)
    controller.onUserPrompt(event.sessionID)
    event.prompt.text = "The goal loop was cleared; acknowledge briefly and do not set a new goal."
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
    controller.onUserPrompt(event.sessionID)
    return true
  }
  if (objective === "") {
    // Bare directive (/goal-loop, /goal-loop-<N> with no objective): update check (or status when off).
    if (goalLoop.invalidCount !== undefined) controller.noteInvalidLoopCount(event.sessionID, goalLoop.invalidCount)
    const action = await handleBareLoop(event.sessionID)
    controller.onUserPrompt(event.sessionID)
    event.prompt.text = action === "update"
      ? "A goal-loop update check was requested; acknowledge briefly and do not set a goal."
      : "Show the current goal loop status."
    return true
  }
  const maxLoops = goalLoop.maxLoops ?? config.maxLoops
  // One arm() for both paths: distil once, then admit that same text as the kickoff and arm it as the
  // condition. The user's own words ride only as a provenance line, never as a competing instruction.
  const originalPrompt = event.prompt.text
  const { status } = await arm({
    sessionID: event.sessionID,
    raw: objective,
    loop: true,
    maxLoops,
    admitted: true,
    setKickoff: (text) => { event.prompt.text = text },
    ...(goalLoop.invalidCount !== undefined ? { invalidCount: goalLoop.invalidCount } : {}),
  })
  // Workstream XLV: the arming-side no-new-gap gate refused (a terminal record was persisted and the notice
  // fired). Restore the user's own line — the directive would tell the model a loop is armed when it is not.
  if (status !== "active") event.prompt.text = originalPrompt
  return true
}

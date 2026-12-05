/**
 * Raw `work` / `stop` directive handling for the prompt hook, modeled on the raw `/loop`
 * directive in `./raw-directive.ts`. Typing exactly `work` arms the work loop in this
 * session: the session first resets its context cold, then an idle-gated automation
 * (every 1 minute, run only after ≥1 minute idle) wakes it to run one careful-agent cycle
 * (`CARE_PROMPT`), reset, and repeat. Typing exactly `stop` disarms by deleting that
 * automation. The hook never compacts or creates automations itself — both would race
 * prompt admission or need host APIs the plugin does not have — so it rewrites the prompt
 * into the steps and the agent executes them with its own tools.
 */
import { CARE_PROMPT, parseWorkTrigger } from "../../core/parse.ts"

export interface WorkPromptEvent {
  readonly sessionID: string
  prompt: { text?: string }
}

export interface WorkDirectiveDeps {
  readonly nestedHeadless: boolean
}

/** Name of the host automation that wakes an armed session; `stop` finds it by this name. */
export const WORK_AUTOMATION_NAME = "Work Loop"

/**
 * The reset handoff. Must fit the `goal_reset_context` cap (10 lines / 600 chars, setup.ts)
 * because the agent passes it verbatim; the post-reset turn reads it as the whole carried
 * context, so NEXT carries the cycle instructions in condensed form.
 */
export const WORK_RECAP = [
  "STATE: work loop armed; context just reset on purpose.",
  "NEXT: run the careful-agent cycle now (inspect tree, instructions, tests, specs, backlog, history; clean+green baseline; smallest safe improvement; verify; report).",
  "WAKE: idle automation repeats reset+cycle; exact `stop` disarms.",
].join("\n")

/** The prompt the wake automation delivers to the armed session on every 1-minute tick. */
export const WORK_WAKE_PROMPT = `Work Loop wake — this automation fires every 1 minute.
Idle gate: if this session was active less than 1 minute ago, end the turn and do nothing else.
If your context is the post-reset work-loop checkpoint (STATE says the work loop was just reset): run the cycle below now, then end the turn. If you cannot tell which branch you are in, prefer the reset branch.
Otherwise call goal_reset_context with exactly this recap and end the turn immediately after that call:
${WORK_RECAP}

Cycle:
${CARE_PROMPT}`

/** The rewritten prompt for a `work` start in `sessionID`: arm the wake, reset, stop there. */
export function workStartText(sessionID: string): string {
  return `Work loop trigger (\`work\`) received for session ${sessionID}. Do exactly this, in order, this turn:
1. Ensure the wake automation exists. List automations first; if none named "${WORK_AUTOMATION_NAME}" targets this session, create one: trigger every 1 minute, action prompt to this session (\`${sessionID}\`) with exactly this prompt:
---
${WORK_WAKE_PROMPT}
---
If no automation tool is available in this harness, skip this step and note that in the recap instead.
2. Call goal_reset_context with exactly this recap:
---
${WORK_RECAP}
---
3. End the turn immediately after that call. Do no cycle work this turn; the wake automation runs it after the reset.`
}

/** The rewritten prompt for a `stop`: delete the wake automation, which disarms the loop. */
export function workStopText(sessionID: string): string {
  return `Work loop stop received for session ${sessionID}. If an automation tool is available, list automations and delete any named "${WORK_AUTOMATION_NAME}" targeting this session; deleting it disarms the loop. Then reply in one line that the work loop is stopped. Do no other work.`
}

/** Returns true when the prompt was a work trigger and has been fully rewritten. */
export async function handleWorkDirective(event: WorkPromptEvent, deps: WorkDirectiveDeps): Promise<boolean> {
  // A nested headless worker shares the owner's storage and directory; arming there would
  // wake the wrong session. The owner session arms its own loop, so the child just sees
  // the plain word.
  if (deps.nestedHeadless) return false
  const text = typeof event.prompt?.text === "string" ? event.prompt.text : ""
  const trigger = parseWorkTrigger(text)
  if (trigger === undefined) return false
  event.prompt.text = trigger === "start" ? workStartText(event.sessionID) : workStopText(event.sessionID)
  return true
}

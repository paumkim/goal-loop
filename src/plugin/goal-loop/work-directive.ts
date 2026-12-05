/**
 * Raw `work` / `stop` directive handling for the prompt hook, modeled on the raw `/loop`
 * directive in `./raw-directive.ts`. Typing exactly `work` resets the session's context cold
 * (`goal_reset_context` with `WORK_RECAP`); the post-reset turn then runs one careful-agent
 * cycle distilled into the recap. Typing `work` again runs another cycle — there is
 * deliberately no wake automation: the earlier 1-minute host automation fired while the
 * session was still active, and its idle gate depended on the agent knowing how long it had
 * been idle, which it cannot know ("the trigger is not knowing it"). While the session is
 * active — the user is there typing — no wake is sent. Continuation is plugin-side instead:
 * `work` arms the watcher in `./work-watcher.ts`, which knows real idleness (execution,
 * host busy stamps, live shells/subagents) and, after 1 minute completely idle, re-runs this
 * trigger when the cycle produced a summary report or sends a retry wake when it did not.
 * Typing exactly `stop` disarms the watcher and deletes any legacy "Work Loop" automation a
 * session may still carry from the earlier design. The hook never resets or touches
 * automations itself — the reset tool and the automation tools belong to the agent/host —
 * so it rewrites the prompt into the steps and the agent executes them with its own tools.
 */
import { parseWorkTrigger } from "../../core/parse.ts"

export interface WorkPromptEvent {
  readonly sessionID: string
  prompt: { text?: string }
}

export interface WorkDirectiveDeps {
  readonly nestedHeadless: boolean
  /** Called when a `work` start is rewritten: arm the idle watcher for this session. */
  readonly onWorkStart?: (sessionID: string) => void
  /** Called when a `stop` is rewritten: disarm the idle watcher for this session. */
  readonly onWorkStop?: (sessionID: string) => void
}

/** Name of the legacy wake automation (earlier design, now removed); `work`/`stop` delete leftovers by this name. */
export const WORK_AUTOMATION_NAME = "Work Loop"

/**
 * The reset handoff. Must fit the `goal_reset_context` cap (10 lines / 600 chars, setup.ts)
 * because the agent passes it verbatim; the post-reset turn reads it as the whole carried
 * context, so NEXT carries the careful-agent cycle in distilled form (the verbatim cycle
 * text does not fit the cap, which is why no automation carried it anymore either).
 */
export const WORK_RECAP = [
  "STATE: work loop armed; context just reset on purpose.",
  "NEXT: run one careful-agent cycle now: inspect tree/instructions/tests/specs/backlog/history, confirm clean+green baseline, pick the smallest safe high-value improvement (not satisfied/churn/speculative), follow repo rules, add regression test, run required checks, report with verified facts distinguished from assumptions; nothing safe remains: say so with evidence.",
  "WAKE: only after 1 minute completely idle (no execution, tools, or subagents): summary report produced → `work` again; none → retry wake. Exact `stop` disarms.",
].join("\n")

/** The rewritten prompt for a `work` start in `sessionID`: clean up any legacy wake, reset, stop there. */
export function workStartText(sessionID: string): string {
  return `Work loop trigger (\`work\`) received for session ${sessionID}. Do exactly this, in order, this turn:
1. If an automation tool is available, list automations and delete any named "${WORK_AUTOMATION_NAME}" targeting this session. That is legacy cleanup only: the wake automation is removed by design — it fired while the session was still active and its idle gate depended on knowledge the agent does not have, so no wake is sent while the session is active. If no automation tool is available, skip this step.
2. Call goal_reset_context with exactly this recap:
---
${WORK_RECAP}
---
3. End the turn immediately after that call. Do no cycle work this turn; the post-reset turn runs the cycle from the recap.`
}

/** The rewritten prompt for a `stop`: delete any legacy wake automation, which leaves nothing armed. */
export function workStopText(sessionID: string): string {
  return `Work loop stop received for session ${sessionID}. If an automation tool is available, list automations and delete any named "${WORK_AUTOMATION_NAME}" targeting this session, including any legacy wake automation from the earlier design. Then reply in one line that the work loop is stopped. Do no other work.`
}

/**
 * The retry wake for an armed session that went completely idle for 1 minute WITHOUT
 * producing a summary report: the cycle turn was lost or ended empty, so the loop must not
 * silently stop. Runs the cycle in the still-carried context — deliberately no reset, the
 * context is the cycle's own working memory.
 */
export function workRetryText(sessionID: string): string {
  return `Work loop retry wake for session ${sessionID}: the previous cycle turn ended after 1 minute completely idle without producing a summary report. Run the careful-agent cycle now, in this turn, from the cycle text below — do NOT reset context (this turn still carries the cycle context) and do NOT wait for another trigger. Finish with a summary report (what changed and why, choice rationale, files changed, verification commands and results, remaining risks) and end the turn; if nothing safe and valuable remains, say so with evidence in that report.
---
${WORK_RECAP.split("\n").slice(1).join("\n")}
---`
}

/** Returns true when the prompt was a work trigger and has been fully rewritten. */
export async function handleWorkDirective(event: WorkPromptEvent, deps: WorkDirectiveDeps): Promise<boolean> {
  // A nested headless worker shares the owner's storage and directory; resetting there would
  // reset nothing useful and could confuse the owner's session. The owner session runs its
  // own loop, so the child just sees the plain word.
  if (deps.nestedHeadless) return false
  const text = typeof event.prompt?.text === "string" ? event.prompt.text : ""
  const trigger = parseWorkTrigger(text)
  if (trigger === undefined) return false
  event.prompt.text = trigger === "start" ? workStartText(event.sessionID) : workStopText(event.sessionID)
  if (trigger === "start") deps.onWorkStart?.(event.sessionID)
  else deps.onWorkStop?.(event.sessionID)
  return true
}

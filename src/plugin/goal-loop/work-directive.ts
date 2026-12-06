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
 * Selection is batched per theme/subsystem, never the smallest slice: the watcher re-wakes
 * every idle minute, so one tiny item per wake turns a single audit into dozens of leases.
 */
export const WORK_RECAP = [
  "STATE: work loop armed — autonomous mode; reset on purpose.",
  "NEXT: own one full cycle now, no asking: inspect backlog/history, specs, tests, tree/instructions; confirm clean+green baseline; claim ONE batched lease per theme/subsystem — all related items/sites (behavior fixes first, pure logging last), never a lone tiny slice if siblings remain. Fix → regression test → land via coordinator; report verified facts vs assumptions. Nothing safe: ≤3 lines, evidence; never manufacture churn.",
  "WAKE: watcher re-triggers after 1 minute completely idle post-report (none → retry). Typing `stop` disarms.",
].join("\n")

/**
 * The rewritten prompt for a `work` start: hand the session to autonomous mode, reset, stop there.
 * `legacyCleanup` is for the manual first arm only — deleting a leftover "Work Loop" automation is a
 * one-time chore. The watcher's self-wake passes `false`: repeating a tool search for an automation
 * design that no longer exists, once a minute forever, is pure churn in every cycle prompt.
 */
export function workStartText(sessionID: string, options: { readonly legacyCleanup?: boolean } = {}): string {
  if (options.legacyCleanup === false) {
    return `Work loop wake: your last cycle produced a summary report and the session has been completely idle for 1 minute. You are autonomous now — no check-ins, no permission-seeking. This turn, in order:
1. Call goal_reset_context with exactly this recap:
---
${WORK_RECAP}
---
2. Stop there — do not start the cycle in this turn; the post-reset turn owns it end-to-end.`
  }
  return `Work loop trigger (\`work\`) received for session ${sessionID}. You are autonomous now — no check-ins, no permission-seeking. This turn, in order:
1. Delete any legacy "${WORK_AUTOMATION_NAME}" automation targeting this session (skip if no automation tool).
2. Call goal_reset_context with exactly this recap:
---
${WORK_RECAP}
---
3. Stop there — do not start the cycle in this turn; the post-reset turn owns the next cycle end-to-end.`
}

/** The rewritten prompt for a `stop`: delete any legacy wake automation, which leaves nothing armed. */
export function workStopText(sessionID: string): string {
  return `Work loop stop received for session ${sessionID}: delete any legacy "${WORK_AUTOMATION_NAME}" automation targeting this session (skip if no automation tool), then reply one line that the work loop is stopped. No other work.`
}

/**
 * The retry wake for an armed session that went completely idle for 1 minute WITHOUT
 * producing a summary report: the cycle turn was lost or ended empty, so the loop must not
 * silently stop. Runs the cycle in the still-carried context — deliberately no reset, the
 * context is the cycle's own working memory.
 */
export function workRetryText(sessionID: string): string {
  return `Work loop retry wake for session ${sessionID}: the last cycle ended after 1 minute completely idle without producing a summary report. You are autonomous now — run the cycle in this turn, no reset (this context is your working memory), no check-ins:
---
${WORK_RECAP.split("\n").slice(1).join("\n")}
---
Finish with a summary report (what changed, why, files, verification, risks); nothing safe left → say so briefly (≤3 lines) with evidence; never manufacture churn.`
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

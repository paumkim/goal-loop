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
 *
 * Between cycles, a cycle may leave a one-shot passing note at `HANDOFF_PATH` in the project
 * directory: written (overwritten, never appended) before its summary report, read and deleted
 * first thing by the post-reset cycle, and deleted on `stop`. It is plain agent-mediated text —
 * the plugin never parses or injects it — so an unconsumed note stays a visible untracked file
 * instead of silently inflating every later context.
 *
 * When a cycle finds nothing safe, the belt is empty — and an idle minute is wasted motion,
 * so the wake cadence never changes. Instead the watcher advances one step per wake through
 * `BELT_STEPS`: each step is a single existing machine check, and the step for this wake rides
 * in the recap's BELT line. A step either surfaces items to claim or records clean. A clean
 * step does not end the cycle: the recap turns it into one evidenced hunt (missing feature,
 * uncovered edge, dead path) so the agent looks for real work before it reports none.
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
 * The one-shot passing note a finished cycle leaves for the next one, relative to the session's
 * project directory. Exactly one file: overwritten per cycle and deleted when read (or on
 * `stop`), so stale notes cannot accumulate or be carried forward — the `HANDOFF:` recap line
 * below is the only mechanism, with no plugin file I/O behind it.
 */
export const HANDOFF_PATH = ".goal-loop/handoff.md"

/**
 * The empty-belt rotation: one existing machine check per step, in wake order. `run` is the
 * exact command for the step, resolved from the project root (repo-relative path or package
 * script) so a cold session never has to guess a PATH; the recap cap still holds at every
 * step. The watcher owns the step index; the cycle only executes the step its recap names.
 * Cadence is deliberately absent here: steps replace idle time, never stretch it.
 */
export const BELT_STEPS: readonly { readonly id: string; readonly run: string }[] = [
  { id: "harvest", run: "bun script/diag/backlog-harvest.ts --candidates" },
  { id: "doctor", run: "packages/coordinator/bin/coordinator doctor --json" },
  { id: "hygiene-core", run: "bun run hygiene src/core" },
  { id: "hygiene-runtime-plugin", run: "bun run hygiene src/runtime src/plugin" },
  { id: "diag", run: "bun run diag" },
  { id: "docs-watch", run: "bun script/gate/docs-watch.ts check" },
]

/** The belt step a wake index names, wrapping around the rotation; garbage indexes read as the first step. */
export function beltStepFor(stepIndex: number): { readonly id: string; readonly run: string; readonly index: number } {
  const finite = Number.isFinite(stepIndex) ? Math.trunc(stepIndex) : 0
  const index = ((finite % BELT_STEPS.length) + BELT_STEPS.length) % BELT_STEPS.length
  return { ...BELT_STEPS[index]!, index }
}

/**
 * The reset handoff. Must fit the `goal_reset_context` cap (10 lines / 900 chars, setup.ts)
 * because the agent passes it verbatim; the post-reset turn reads it as the whole carried
 * context, so NEXT carries the careful-agent cycle in distilled form (the verbatim cycle
 * text does not fit the cap, which is why no automation carried it anymore either).
 * Selection is batched per theme/subsystem, never the smallest slice: the watcher re-wakes
 * every idle minute, so one tiny item per wake turns a single audit into dozens of leases.
 * HANDOFF covers what the fixed recap cannot: the previous cycle's one-shot note at
 * `HANDOFF_PATH`, read+deleted first (verify-or-discard, never carried forward) and rewritten
 * before the report only when the next cycle needs facts no commit/backlog/spec already holds.
 */
export function workRecap(stepIndex = 0): string {
  const step = beltStepFor(stepIndex)
  return [
    "STATE: work loop armed, autonomous.",
    `HANDOFF: ${HANDOFF_PATH}: read first, verify-or-discard vs tree/backlog, delete; never carry forward. Before report, overwrite (≤15 lines; After: <short HEAD>·<date>; Done/Watch out/Noted) only facts beyond commits/backlog/specs; else nothing.`,
    `BELT ${step.index + 1}/${BELT_STEPS.length} ${step.id} (nothing safe): run \`${step.run}\`; hit→claim, clean→hunt.`,
    "NEXT: own one full cycle now, no asking: backlog/specs/tests/tree; clean+green baseline; ONE batched lease per theme/subsystem (behavior fixes first, pure logging last), never a lone tiny slice; resume an existing claimed lease. Fix→regression test→hygiene→land; verified facts vs assumptions. Hunt: ONE evidenced gap (missing feature, uncovered edge, dead path)→claim; exhausted: 1 short line, hash+why; never manufacture churn.",
    "WAKE: 1 min fully idle post-report re-triggers (none → retry).",
  ].join("\n")
}

/** The recap for a manual `work` start (belt step 1); watcher wakes pass their persisted step instead. */
export const WORK_RECAP = workRecap()

/**
 * The rewritten prompt for a `work` start: hand the session to autonomous mode, reset, stop there.
 * `legacyCleanup` is for the manual first arm only — deleting a leftover "Work Loop" automation is a
 * one-time chore. The watcher's self-wake passes `false`: repeating a tool search for an automation
 * design that no longer exists, once a minute forever, is pure churn in every cycle prompt.
 */
export function workStartText(
  _sessionID: string,
  options: { readonly legacyCleanup?: boolean; readonly stepIndex?: number } = {},
): string {
  const recap = workRecap(options.stepIndex ?? 0)
  if (options.legacyCleanup === false) {
    return `Work loop wake: your last cycle produced a summary report and the session has been completely idle for 1 minute. You are autonomous now — no check-ins, no permission-seeking. This turn, in order:
1. Call goal_reset_context with exactly this recap:
---
${recap}
---
2. Stop there — do not start the cycle in this turn; the post-reset turn owns it end-to-end.`
  }
  return `Work loop trigger (\`work\`) received. You are autonomous now — no check-ins, no permission-seeking. This turn, in order:
1. Delete any legacy "${WORK_AUTOMATION_NAME}" automation targeting this session (skip if no automation tool).
2. Call goal_reset_context with exactly this recap:
---
${recap}
---
3. Stop there — do not start the cycle in this turn; the post-reset turn owns the next cycle end-to-end.`
}

/** The rewritten prompt for a `stop`: delete any legacy wake automation and any passing note, which leaves nothing armed. */
export function workStopText(_sessionID: string): string {
  return `Work loop stop received: delete any legacy "${WORK_AUTOMATION_NAME}" automation targeting this session (skip if no automation tool) and delete ${HANDOFF_PATH} in the project directory if present (a stale passing note must not survive a stop), then reply one line that the work loop is stopped. No other work.`
}

/**
 * The retry wake for an armed session that went completely idle for 1 minute WITHOUT a genuine
 * completion report: the cycle turn was lost, stalled or ended empty, so the loop must not
 * silently stop. Runs the cycle in the still-carried context — deliberately no reset, the
 * context is the cycle's own working memory.
 */
export function workRetryText(_sessionID: string, stepIndex = 0): string {
  return `Work loop retry wake: the last turn went idle without a genuine completion report. You are autonomous now — continue the current cycle in this turn, no reset (this context is your working memory), no check-ins:
---
${workRecap(stepIndex).split("\n").slice(1).join("\n")}
---
Finish with a summary report (what changed, why, files, verification, risks); nothing safe left → 1 short line, hash+why; never manufacture churn.`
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

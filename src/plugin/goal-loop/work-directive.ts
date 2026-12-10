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
 * Watcher report wakes send `workWakeText` — the recap itself, with no host compaction or reset:
 * a compaction turn to carry two lines the wake already states is wasted tokens. The context hook
 * slices pre-wake history off model-bound requests at the wake message (`sliceFromLastWorkWake`),
 * so the recap bounds the next cycle exactly as a cold reset would. Manual `work` stays
 * agent-mediated via `workStartText`.
 * Typing exactly `stop` disarms the watcher and deletes any legacy "Work Loop" automation a
 * session may still carry from the earlier design. The hook never resets or touches
 * automations itself — the reset tool and the automation tools belong to the agent/host —
 * so it rewrites the prompt into the steps and the agent executes them with its own tools.
 *
 * Between cycles, a cycle may leave a one-shot passing note at `handoffPathForSession(sessionID)`
 * in the project directory: written (overwritten, never appended) before its summary report, read
 * and deleted first thing by the post-reset cycle, and deleted on `stop`. It is plain
 * agent-mediated text — the plugin never parses or injects it — but `session.deleted` removes an
 * abandoned session's own note. Parallel sessions in one directory never share or remove it.
 *
 * When a cycle finds nothing safe, the belt is empty — and an idle minute is wasted motion,
 * so the wake cadence never changes. Instead the watcher advances one step per wake through
 * the project's belt (`beltStepsFor` in `./work-belt.ts`): each step is a single existing
 * machine check, and the step for this wake rides in the recap's BELT line. A step either
 * surfaces items to claim or records clean. A clean step does not end the cycle: the recap
 * turns it into one evidenced hunt (missing feature, uncovered edge, dead path) so the agent
 * looks for real work before it reports none. On a repeat pass the same clean step owes one
 * small promised-but-absent feature instead of a repeated hunt, so a fully clean belt still
 * improves the tree one increment at a time without bloating any single lease.
 */
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { parseWorkTrigger } from "../../core/parse.ts"
import { WORK_WAKE_PREFIX } from "../../core/prompts/shared.ts"
import { BELT_STEPS, beltStepFor, type BeltStep } from "./work-belt.ts"

export { BELT_STEPS, beltStepFor, type BeltStep } from "./work-belt.ts"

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
  /** Belt resolved for the session's project directory; absent keeps the goal-loop default. */
  readonly belt?: readonly BeltStep[]
}

/** Name of the legacy wake automation (earlier design, now removed); `work`/`stop` delete leftovers by this name. */
export const WORK_AUTOMATION_NAME = "Work Loop"

/** Legacy shared path, retained for compatibility; session handoffs use `handoffPathForSession`. */
export const HANDOFF_PATH = ".goal-loop/handoff.md"

/** Session-specific handoff note, relative to the session's project directory. */
export const handoffPathForSession = (sessionID: string): string => `.goal-loop/handoff-${encodeURIComponent(sessionID)}.md`

/** Remove only this session's note; a missing note is already clean. */
export const removeSessionHandoff = (projectDirectory: string, sessionID: string): Promise<void> =>
  rm(join(projectDirectory, handoffPathForSession(sessionID)), { force: true })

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
 *
 * The BELT line carries how many times this step has been offered since the loop was
 * armed, including this wake. It is the post-reset agent's backtracker: a step on its
 * second or third visit says the area was already scanned and found nothing, so the agent
 * must not repeat the same hunt — on a repeat pass a clean step instead owes one small
 * spec/README-promised feature the code lacks (see `featurePass` below). The count is
 * derived from the persisted `stepIndex` (one
 * wrap per full belt pass) instead of stored separately, so a failed wake's rolled-back
 * index rolls the count back too; a belt that changed length mid-session only shifts the
 * count. The badge is capped at four characters ("×99+") so the cap above holds for every
 * belt step.
 */
export function workRecap(stepIndex = 0, belt: readonly BeltStep[] = BELT_STEPS): string {
  const step = beltStepFor(stepIndex, belt)
  const runs = belt.length > 0 && Number.isFinite(stepIndex) ? Math.floor(Math.max(0, stepIndex) / belt.length) + 1 : 1
  const badge = runs > 1 ? ` ×${runs > 99 ? "99+" : runs}` : ""
  // A repeat pass (badge ×2+) has already offered every belt step once: a clean step there
  // owes the smallest spec/README-promised feature the code lacks — one small increment per
  // cycle on the existing surface — instead of repeating the first pass's hunt. The quoted
  // promise vs absent code is its evidence, so it cannot become manufactured churn, and a
  // feature too big for one cycle goes to the backlog rather than bloating this lease.
  const featurePass = runs >= 2
  const sliceRule = featurePass ? "lone small feature ok" : "never a lone tiny slice"
  const buildRule = featurePass ? "Build→new test→hygiene→land." : "Fix→regression test→hygiene→land; verified facts vs assumptions."
  const huntOrFeature = featurePass
    ? "Feature: ONE small promised-but-absent feature (spec/README≠code, quote both)→claim+test+land on existing surface; too big→backlog."
    : "Hunt: ONE evidenced gap (missing feature, uncovered edge, dead path)→claim; exhausted: 1 short line, hash+why; never manufacture churn."
  return [
    "STATE: work loop armed, autonomous.",
    `HANDOFF: call goal_handoff_path; read first, verify-or-discard vs tree/backlog, delete; never carry forward. Before report, overwrite (≤15 lines; After: <short HEAD>·<date>; Done/Watch out/Noted) only facts beyond commits/backlog/specs; else nothing.`,
    `BELT ${step.index + 1}/${belt.length} ${step.id}${badge} (nothing safe): \`${step.run}\`; hit→claim, clean→${featurePass ? "feature" : "hunt"}.`,
    `NEXT: own one full cycle now, no asking: backlog/specs/tests/tree; clean+green baseline; ONE batched lease per theme/subsystem (behavior fixes first, pure logging last), ${sliceRule}; resume an existing claimed lease. ${buildRule} ${huntOrFeature}`,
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
  options: { readonly legacyCleanup?: boolean; readonly stepIndex?: number; readonly belt?: readonly BeltStep[] } = {},
): string {
  const recap = workRecap(options.stepIndex ?? 0, options.belt ?? BELT_STEPS)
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

/**
 * The wake prompt for a watcher report wake: the recap itself is the carried context — no host
 * compaction, no reset call, this turn runs the cycle end-to-end. The context hook slices model-bound
 * history at this message (`sliceFromLastWorkWake` anchors on the prefix + recap state line), so
 * cycles stay bounded without a compaction turn. Duplicating the recap in the `---` block is
 * deliberate: the belt step must be visible even if the host does not surface anything else.
 */
export function workWakeText(_sessionID: string, options?: { stepIndex?: number; belt?: readonly BeltStep[] }): string {
  const recap = workRecap(options?.stepIndex ?? 0, options?.belt ?? BELT_STEPS)
  return `${WORK_WAKE_PREFIX} this recap is your carried context from here on — history before this wake is not carried forward, and there is no compaction: do not call goal_reset_context. You are autonomous now — no check-ins, no permission-seeking. Run ONE full careful-agent cycle in this turn, end to end: first call goal_handoff_path, read that note, verify-or-discard vs tree/backlog, delete it (never carry forward); then backlog/specs/tests/tree, clean+green baseline, claim work per the recap; finish with a summary report (what changed, why, files, verification, risks); nothing safe left → 1 short line, hash+why; never manufacture churn.
---
${recap}
---`
}

/** The rewritten prompt for a `stop`: delete any legacy wake automation and any passing note, which leaves nothing armed. */
export function workStopText(sessionID: string): string {
  return `Work loop stop received: delete any legacy "${WORK_AUTOMATION_NAME}" automation targeting this session (skip if no automation tool) and delete ${handoffPathForSession(sessionID)} in the project directory if present (a stale passing note must not survive a stop), then reply one line that the work loop is stopped. No other work.`
}

/**
 * The retry wake for an armed session that went completely idle for 1 minute WITHOUT a genuine
 * completion report: the cycle turn was lost, stalled or ended empty, so the loop must not
 * silently stop. Runs the cycle in the still-carried context — deliberately no reset, the
 * context is the cycle's own working memory.
 */
export function workRetryText(_sessionID: string, stepIndex = 0, belt: readonly BeltStep[] = BELT_STEPS): string {
  return `Work loop retry wake: the last turn went idle without a genuine completion report. You are autonomous now — continue the current cycle in this turn, no reset (this context is your working memory), no check-ins:
---
${workRecap(stepIndex, belt).split("\n").slice(1).join("\n")}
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
  event.prompt.text = trigger === "start" ? workStartText(event.sessionID, deps.belt === undefined ? {} : { belt: deps.belt }) : workStopText(event.sessionID)
  if (trigger === "start") deps.onWorkStart?.(event.sessionID)
  else deps.onWorkStop?.(event.sessionID)
  return true
}

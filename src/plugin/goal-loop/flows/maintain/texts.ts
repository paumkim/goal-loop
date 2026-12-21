/**
 * Maintain flow wording: the recap and every wake/start text the work trigger and watcher send
 * for the maintain flow. This is the canonical home of the current work-loop prompt text; the
 * dispatcher (`handleWorkDirective`) and watcher reach it only through the `WorkFlow` plug
 * (`work-flow.ts`), so a future flow can supply different wording behind the same socket
 * without touching the chassis. Moving these strings changed no byte of them.
 *
 * The recap must fit the `goal_reset_context` cap (10 lines / 900 chars, setup.ts) because the
 * agent passes it verbatim; the post-reset turn reads it as the whole carried context.
 */
import { WORK_RETRY_WAKE_PREFIX, WORK_WAKE_PREFIX } from "../../../../core/prompts/shared.ts"
import { BELT_STEPS } from "./belt.ts"
import { beltStepFor, type BeltStep } from "../../work-belt.ts"

/** Name of the legacy wake automation (earlier design, now removed); the `stop` RPC deletes leftovers by this name. */
export const WORK_AUTOMATION_NAME = "Work Loop"

export const FIRST_WORK_BOOTSTRAP_LINE =
  "BOOTSTRAP first run: verify scaffold landed (missing→solo), find check cmd→green baseline, seed backlog if none."

/**
 * The reset handoff. Must fit the `goal_reset_context` cap (10 lines / 900 chars, setup.ts)
 * because the agent passes it verbatim; the post-reset turn reads it as the whole carried
 * context, so NEXT carries the careful-agent cycle in distilled form (the verbatim cycle
 * text does not fit the cap, which is why no automation carried it anymore either).
 * Selection is batched per theme/subsystem, never the smallest slice: the watcher re-wakes
 * every idle minute, so one tiny item per wake turns a single audit into dozens of leases.
 * The HANDOFF line states the previous cycle's note status, resolved by the caller at build time
 * so the recap carries information instead of an investigation order — with one exception: a
 * resolved-absent note emits no HANDOFF line at all. Even `HANDOFF: none.` was enough to send the
 * post-reset agent checking for a note on every cold start, so silence is the absent shape.
 * Pending orders the read+delete (verify-or-discard, never carried forward), and an unresolved
 * caller keeps the lookup instruction. The pending shape names the tool, not the per-session
 * path: a long session id's path (or the inlined ≤15-line note) would push the longest belt
 * step past the cap. The outbound rule — rewrite before the report only facts no
 * commit/backlog/spec already holds — rides in every shape: on the HANDOFF line when pending or
 * unresolved, and on the NEXT tail (without naming the note or its tool) when absent, so writing
 * the next note stays possible without priming an inbound check at cycle start.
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
 *
 * The first-work shape (`options.firstWork`, resolved by the caller from
 * `./work-bootstrap.ts`) exists once per freshly scaffolded project: the startup scaffold landed
 * silently at plugin load, so the recap gains the BOOTSTRAP line ordering a scaffold/check-command/
 * backlog verification, and drops the NEXT clauses that line subsumes (the backlog/baseline hunt
 * opening, the resume-a-lease clause — nothing is claimed yet — and the verified-facts tail the
 * bootstrap verification itself carries) plus a shortened WAKE line, which
 * keeps even the longest belt step inside the cap in every handoff shape. Every other shape is
 * byte-identical to the plain recap.
 */
export function workRecap(
  stepIndex = 0,
  belt: readonly BeltStep[] = BELT_STEPS,
  handoffPending?: boolean,
  options?: { readonly firstWork?: boolean },
): string {
  const firstWork = options?.firstWork === true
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
  const buildRule = featurePass ? "Build→new test→hygiene→land." : `Fix→regression test→hygiene→land${firstWork ? "" : "; verified facts vs assumptions"}.`
  const huntOrFeature = featurePass
    ? "Feature: ONE small promised-but-absent feature (spec/README≠code, quote both)→claim+test+land on existing surface; too big→backlog."
    : "Hunt: ONE evidenced gap (missing feature, uncovered edge, dead path)→claim; exhausted: 1 short line, hash+why; never manufacture churn."
  const writeRule = "Before report, overwrite (≤15 lines; After: <short HEAD>·<date>; Done/Watch out/Noted) only facts beyond commits/backlog/specs; else nothing."
  // Resolved absent: no HANDOFF line at all — see the doc comment above. The outbound write rule
  // still rides the NEXT tail, phrased without the note's name or tool so it cannot prime a check.
  const handoffLine = handoffPending === true
    ? `HANDOFF: pending — call goal_handoff_path, read, verify-or-discard vs tree/backlog, delete. ${writeRule}`
    : handoffPending === false
      ? undefined
      : `HANDOFF: call goal_handoff_path; read first, verify-or-discard vs tree/backlog, delete; never carry forward. ${writeRule}`
  const writeTail = handoffPending === false
    ? " Before report, overwrite your ≤15-line note (After: <short HEAD>·<date>; Done/Watch out/Noted) only with facts beyond commits/backlog/specs; else nothing."
    : ""
  return [
    "STATE: work loop armed, autonomous.",
    ...(firstWork ? [FIRST_WORK_BOOTSTRAP_LINE] : []),
    ...(handoffLine ? [handoffLine] : []),
    `BELT ${step.index + 1}/${belt.length} ${step.id}${badge} (nothing safe): \`${step.run}\`; hit→claim, clean→${featurePass ? "feature" : "hunt"}.`,
    `NEXT: own one full cycle now, no asking: ${firstWork ? "" : "backlog/specs/tests/tree; clean+green baseline; "}ONE batched lease per theme/subsystem (behavior fixes first, pure logging last), ${sliceRule}; ${firstWork ? "" : "resume an existing claimed lease. "}${buildRule} ${huntOrFeature}${writeTail}`,
    firstWork ? "WAKE: 1 min fully idle → re-trigger." : "WAKE: 1 min fully idle post-report re-triggers (none → retry).",
  ].join("\n")
}

const AUTONOMY = "You are autonomous now — no check-ins, no permission-seeking. Automate repetition: a step done twice becomes a script; prefer machine checks and filtered output."
const REPORT_CONTRACT = "finish with a summary report (what changed, why, files, verification, risks); open research backlog items go first; after verified landing mark the item done with evidence; nothing safe left → 1 short line, hash+why; never manufacture churn."

/**
 * The rewritten prompt for a `work` start: hand the session to autonomous mode, reset, stop there.
 * `legacyCleanup` is for the manual first arm only — deleting a leftover "Work Loop" automation is a
 * one-time chore. The watcher's self-wake passes `false`: repeating a tool search for an automation
 * design that no longer exists, once a minute forever, is pure churn in every cycle prompt.
 */
export function workStartText(
  _sessionID: string,
  options: { readonly legacyCleanup?: boolean; readonly stepIndex?: number; readonly belt?: readonly BeltStep[]; readonly handoffPending?: boolean; readonly firstWork?: boolean } = {},
): string {
  const recap = workRecap(options.stepIndex ?? 0, options.belt ?? BELT_STEPS, options.handoffPending, { firstWork: options.firstWork })
  if (options.legacyCleanup === false) {
    return `Work loop wake: your last cycle produced a summary report and the session has been completely idle for 1 minute. ${AUTONOMY} This turn, in order:
1. Call goal_reset_context with exactly this recap:
---
${recap}
---
2. Stop there — do not start the cycle in this turn; the post-reset turn owns it end-to-end.`
  }
  return `Work loop trigger (\`work\`) received. ${AUTONOMY} This turn, in order:
1. Delete any legacy "${WORK_AUTOMATION_NAME}" automation targeting this session (skip if no automation tool).
2. Call goal_reset_context with exactly this recap:
---
${recap}
---
3. Stop there — do not start the cycle in this turn; the post-reset turn owns the next cycle end-to-end.`
}

/**
 * The shared body of the post-reset wake texts: the plugin has already reset the context cold
 * (carrying the recap below), so this turn runs the cycle end-to-end instead of instructing
 * another `goal_reset_context` call. Duplicating the checkpoint summary in the `---` block is
 * deliberate: the belt step must be visible even if the host does not surface the summary.
 */
const postResetWakeText = (opening: string, recap: string): string =>
  `${opening} ${AUTONOMY} Run ONE full careful-agent cycle in this turn, end to end: backlog/specs/tests/tree, clean+green baseline, claim work per the recap; ${REPORT_CONTRACT}
---
${recap}
---`

/** The POST-reset wake prompt for a watcher report wake. */
export function workWakeText(_sessionID: string, options?: { stepIndex?: number; belt?: readonly BeltStep[]; handoffPending?: boolean }): string {
  return postResetWakeText(
    `${WORK_WAKE_PREFIX} your context was just reset cold — the recap below is already your carried context; do not call goal_reset_context again.`,
    workRecap(options?.stepIndex ?? 0, options?.belt ?? BELT_STEPS, options?.handoffPending),
  )
}

/**
 * The retry wake for an armed session that went completely idle for 1 minute WITHOUT a genuine
 * completion report AND without a wired reset: the cycle turn was lost, stalled or ended empty,
 * so the loop must not silently stop and there is nothing to reset with. Runs the cycle in the
 * still-carried context — the only option left, the context is the cycle's own working memory.
 */
export function workRetryText(_sessionID: string, stepIndex = 0, belt: readonly BeltStep[] = BELT_STEPS, handoffPending?: boolean): string {
  return `${WORK_RETRY_WAKE_PREFIX} the last turn went idle without a genuine completion report. You are autonomous now — continue the current cycle in this turn, no reset (this context is your working memory), no check-ins:
---
${workRecap(stepIndex, belt, handoffPending).split("\n").slice(1).join("\n")}
---
Finish with a summary report (what changed, why, files, verification, risks); nothing safe left → 1 short line, hash+why; never manufacture churn.`
}

/**
 * The retry wake when the plugin could reset the context: the last turn went idle without a
 * completion report, so nothing from its transcript is trustworthy memory. The recap and the
 * tree are the carried state (the recap states any pending handoff note), exactly as in a
 * report wake; the opening tells the agent to re-derive the cycle instead of assuming
 * mid-cycle memory.
 */
export function workRetryWakeText(_sessionID: string, options?: { stepIndex?: number; belt?: readonly BeltStep[]; handoffPending?: boolean }): string {
  return postResetWakeText(
    `${WORK_WAKE_PREFIX} retry: the last turn went idle without a completion report and your context was just reset cold. The recap below and the tree are your carried state; re-derive the cycle from them, never from memory.`,
    workRecap(options?.stepIndex ?? 0, options?.belt ?? BELT_STEPS, options?.handoffPending),
  )
}

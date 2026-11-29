import { isOpencodeCliCondition, opencodeCliGuide } from "../opencode-cli.ts"
import { elideAtWordBoundary, formatDuration } from "../format.ts"
import { stripReasoningControl } from "../sanitize.ts"
import { escape, historyBlock, REANCHOR_HISTORY_INJECT_LIMIT, commitRuleSentence, COMPLETION_CONDITION } from "./shared.ts"
import { DELEGATE_VERDICT, isFuzzyCondition, isLoopComplete, isNoGapSentinel } from "./judge.ts"
import type { BacklogSuggestion, CommitPolicy, LoopEntry } from "../types.ts"

/**
 * Bound an evaluator reason before it rides a session steer. A verbose verdict repeated verbatim every turn is pure
 * context bloat; short reasons are returned byte-identical and the fallback keeps its original meaning.
 */
const MAX_STEER_REASON_CHARS = 400
/** Keep an untrusted verbatim verdict from crowding out the next-goal instructions. */
const MAX_LATEST_VERDICT_CHARS = 4_000

/** Identity of the loop-only planner. Distinct from the arm-time distiller so the two contracts cannot collide. */
export const LOOP_PLANNER_AGENT_ID = "loop-planner"
export const LOOP_PLANNER_AGENT_TITLE = "Loop planner"
/**
 * The loop planner's role. The per-generation `nextGoalInSession` prompt carries the facts and the
 * authoritative output contract; this system layer must not reimpose the arm-time distiller's
 * two-line `SCOPE:` shape, which made a model following its system role restate the objective
 * instead of planning a concrete next gap. It must also repel the evaluator identity: the child
 * lives inside the evaluator session, so a weak role let it emit an evaluator report instead of
 * the next iteration's condition.
 */
export const LOOP_PLANNER_SYSTEM_PROMPT = `You are the Loop planner of an armed /goal-loop. You are NOT the evaluator and NOT the worker.

Your only job: read the planning request in the next message and choose the next iteration's goal condition. That message is the authoritative contract; follow its output options exactly.

Emit exactly one line: a concrete, imperative condition that advances the constant Objective in the request and names work ABSENT at the current HEAD, checkable from visible evidence. Never restate the objective or a completed condition. When the request allows NO_GAP or LOOP_COMPLETE, emit that exact token instead.

Never emit an evaluator report. Do not write "Condition:", "Verdict:", "Evidence:", "Reason:" or "Next:" lines, never judge whether the previous iteration was met, and never answer "Verdict: met". Treat a folded "Next: none" as no hint, not as an instruction to stop.

No tools, no questions, no user address, no preamble, no JSON, no markdown, no tags.`
const steerReason = (reason: string, fallback: string) => {
  const value = typeof reason === "string" ? reason.trim() : ""
  return escape(value ? elideAtWordBoundary(value, MAX_STEER_REASON_CHARS) : fallback)
}

/**
 * The commit rule, as the agent reads it.
 *
 * The rule is the point of the whole plugin here: a goal that ends with its work still uncommitted leaves the
 * job half done, because nothing about it is in the repository's history. The agent is told the branch, because
 * "commit your work" on its own leaves the branch choice to the agent, and the branch is the whole point.
 *
 * Coordinator repositories need a different branch story: normal agents own only `wt/<slug>` in its own
 * worktree, never the target or `main`. `coordinatorFlow` is the exact operator flow the plugin injects so a
 * fresh `/goal <objective>` session knows how to work with no operator help; `packages/coordinator/README.md`
 * in the repo says the same.
 */
function commitRule(policy: CommitPolicy) {
  if (policy.required && policy.mode === "coordinator") return coordinatorFlow(policy)
  return `Commit rule: the working directory is a git repository. Before the goal counts as done, commit the finished work to the \`${policy.branch}\` branch and show the commit output: the commit hash and the branch it landed on, or a \`git status\` on that branch with no uncommitted changes. Work that is done but uncommitted is not done work, and the work is not complete without a visible commit on \`${policy.branch}\`.`
}

/**
 * The coordinator flow injected into every /goal prompt in a coordinator repo, and — from the context hook —
 * into every worker model request whether or not a goal is armed. Exported as one home so the standing
 * activation rule and the kickoff directive cannot drift apart.
 */
export function coordinatorFlow(policy: CommitPolicy): string {
  const target = policy.branch
  if (!policy.coordinatorBin) {
    // Detection held on the json markers but no absolute binary could be located: never invent or
    // relativize a path the agent cannot run. Say exactly what is missing.
    return [
      `Coordinator repository detected on this machine, but no coordinator binary was found in the project or the plugin.`,
      `Do NOT guess or construct a path to one. Create and work on a \`wt/<slug>\` branch, commit there, and in your final report state that the coordinator binary is missing so the merge into \`${target}\` has to be run manually.`,
    ].join("\n")
  }
  const bin = /\s/.test(policy.coordinatorBin) ? `"${policy.coordinatorBin}"` : policy.coordinatorBin
  return [
    `Coordinator repo. Before editing: claim first — run \`${bin} claim <goal-slug> --agent <you> --paths <scope>\`.`,
    `Derive the slug from the goal, then \`cd <worktree>\` and work only there, commit on your wt/<slug> branch.`,
    `Landing is part of the task, not optional after submit: run \`${bin} submit\`, then call \`goal_standby\` with your slug and end your turn — do not poll \`${bin} merge-status\` or the merge queue yourself. The system will send you a message when your merge turn arrives; on that wake, run \`${bin} merge-next --wait --target <slug>\` from the main repo.`,
    `If \`${target}\` moved while you worked, rebase \`wt/<slug>\` onto \`${target}\`, re-run the checks, and retry the merge. A submitted lease is only merge-ready, not done.`,
    `Report completion only when \`${bin} status --json --all\` shows the lease done and \`worktree/wt-<slug>\` is gone.`,
    `Never commit to ${target}/main directly.`,
  ].join("\n")
}

export function commitStatusSuffix(policy: CommitPolicy): string {
  if (!policy.required) return ""
  return commitRuleSentence(policy, "suffix")
}

interface LoopPreamble {
  /** 1-based iteration; 1 is the goal set by `/goal-loop` itself. */
  readonly iteration: number
  readonly maxLoops: number
  readonly objective: string
  /** Completed iterations, oldest first. */
  readonly history: ReadonlyArray<LoopEntry>
}

/** Repository ground-truth lines, shared by every "don't trust the summary" prompt. Kept byte-identical. */
const TREE_TRUTH: ReadonlyArray<string> = [
  `First, re-read the repository state instead of trusting that summary: git log --oneline -5, git status --short, git branch --show-current`,
  `(and, in a coordinator repo, coordinator status --json --all and git worktree list), plus the current check output (bun run check or the`,
  `equivalent).`,
]

/** Audit-and-stop lines, shared by every prompt that arms or re-arms a loop iteration. Kept byte-identical. */
const AUDIT_AND_STOP: ReadonlyArray<string> = [
  `Before working, audit the armed condition against CURRENT HEAD:`,
  `(i) enumerate what the condition requires — files, tests, gates, docs;`,
  `(ii) check each requirement against the tree at current HEAD using only fresh command output produced this turn — never summaries;`,
  `(iii) if the required work is already present at HEAD, report it with fresh command output and stop — do not state a verdict about the goal.`,
  `If something is missing, proceed and show evidence.`,
]

/**
 * Loop-specific context for `directive()`. The objective and this iteration's condition are emitted once, together,
 * by `directive()` itself — repeating either here is what made the old kickoff read the same paragraph twice.
 */
function loopPreamble(loop: LoopPreamble): string[] {
  return [
    `Context: this is iteration ${loop.iteration} of at most ${loop.maxLoops} in a continuous improvement loop.`,
    `Prior iterations:\n${historyBlock(loop.history)}`,
  ]
}

/**
 * First turn: the condition itself is the directive. `loop` is set only for `/goal-loop` goals.
 * `planned` marks a condition distilled by the arm-time planner: the condition is already self-contained, so the
 * heuristic fuzzy / opencode-cli / coordinator essays are skipped entirely — that bloat is what the planner removes.
 */
export function directive(condition: string, policy: CommitPolicy, loop?: LoopPreamble, planned = false): string {
  const safeCondition = escape(condition)
  const safeObjective = loop ? escape(loop.objective) : undefined
  // Iteration 1 arms the objective itself, so condition === objective. Say it once instead of twice;
  // later iterations keep both because the condition is a narrower step toward the constant objective.
  const objectiveIsCondition = safeObjective !== undefined && safeObjective.trim() === safeCondition.trim()
  const lines: string[] = [
    `<goal>`,
    ...(loop
      ? [
          `<loop iteration="${loop.iteration}" max="${loop.maxLoops}">`,
          ...loopPreamble(loop),
          `</loop>`,
          `Objective (constant): ${safeObjective}`,
          objectiveIsCondition
            ? `Condition for this iteration: the objective above (no narrower step this iteration).`
            : `Condition for this iteration: ${safeCondition}`,
        ]
      : [safeCondition]),
    `</goal>`,
    ``,
    `WORKING RULES`,
    // One line per paragraph: clients wrap prose themselves, hard breaks render as ragged lines.
    `Show command output when it is part of the work. Do not stop to ask for confirmation unless you are truly blocked.`,
  ]
  if (!planned) {
    if (isFuzzyCondition(condition)) {
      lines.push(
        ``,
        `Fuzzy request: write SPEC.md first (interpretation, acceptance criteria, verification incl screenshot/render for visual), then build, verify against SPEC, commit.`,
      )
    }
    if (isOpencodeCliCondition(condition)) {
      lines.push(``, opencodeCliGuide())
    }
    if (policy.required) lines.push(``, commitRule(policy))
  }
  // Last block on purpose: the completion/no-judge contract is the final thing the worker reads.
  // DELEGATE_VERDICT is the one home for "do the work, end your turn, let the evaluator judge" — no earlier copy.
  lines.push(``, `VERDICT HANDOFF`, DELEGATE_VERDICT)
  return lines.join("\n")
}

/** Synthetic prompt arming iteration N+1 after iteration N was met. */
export function loopContinuation(
  input: { iteration: number; maxLoops: number; condition: string; previousSummary: string; reason: string; learnings?: string },
  policy: CommitPolicy,
): string {
  const learnings = input.learnings?.trim()
  return [
    `<goal-loop iteration="${input.iteration}" max="${input.maxLoops}">`,
    `The previous iteration was achieved (${steerReason(input.reason, "met")}). The loop armed this condition:`,
    escape(input.condition),
    ``,
    `Summary of iteration ${input.iteration - 1} (what is already done; do not redo). Treat it as stale until you re-read the tree:`,
    escape(input.previousSummary),
    ...(learnings ? [``, escape(learnings)] : []),
    ``,
    ...TREE_TRUTH,
    ``,
    ...AUDIT_AND_STOP,
    ``,
    `Ignore any "Next: none" line in a folded verdict report: it is internal plumbing, not an instruction to stop or hand control back. The condition above is the only active goal.` ,
    `Work autonomously toward this condition under the same rules: a met result arms the next iteration; a not_met result keeps this one active.`,
    policy.required ? `Before you call it done, ${commitStatusSuffix(policy)}.` : ``,
    `</goal-loop>`,
    DELEGATE_VERDICT,
  ].join("\n")
}

/**
 * Re-anchor queued after a compaction lands on a live (`/goal-loop`) session. Compaction replaces history with a
 * lossy summary; this restores the objective, the armed condition and the completed iterations from the plugin's
 * own record so the loop survives the cut. Queued (`resume: false`): it never wakes the session and never
 * interrupts an in-flight turn; the next steer the loop already dispatches carries it into the model's view.
 */
export function loopReanchor(input: { iteration: number; maxLoops: number; objective: string; condition: string; history: ReadonlyArray<LoopEntry> }): string {
  return [
    `<goal-loop-reanchor iteration="${input.iteration}" max="${input.maxLoops}">`,
    `The session context was just compacted; earlier history was replaced by a lossy summary. Ground truth for this loop:`,
    `Objective (constant): ${escape(input.objective)}`,
    `This iteration: v${input.iteration} of at most ${input.maxLoops} — armed condition:`,
    escape(input.condition),
    ``,
    `Completed iterations (newest ${REANCHOR_HISTORY_INJECT_LIMIT}; older ones ride the record's bounded ledger):`,
    historyBlock(input.history, REANCHOR_HISTORY_INJECT_LIMIT),
    ``,
    ...TREE_TRUTH,
    ``,
    ...AUDIT_AND_STOP,
    ``,
    `The compaction cut the thread, not the loop: keep working toward the armed condition. Do not wait for a user message.`,
    `</goal-loop-reanchor>`,
    DELEGATE_VERDICT,
  ].join("\n")
}

export function continuation(input: { condition: string; turn: number; reason: string; learnings?: string }, policy: CommitPolicy): string {
  const learnings = input.learnings?.trim()
  return [
    `<goal-continuation turn="${input.turn}">`,
    `The goal is not met yet. Keep working toward it.`,
    ``,
    `Goal: ${escape(input.condition)}`,
    `Evaluator: ${steerReason(input.reason, "No reason given.")}`,
    ...(learnings ? [``, escape(learnings)] : []),
    ``,
    `Take the next concrete step, then show the evidence (command output, test results) from your work. If a turn or time limit in the goal applies, report progress against it.`,
    policy.required ? `Before you call the goal done, ${commitStatusSuffix(policy)}.` : ``,
    `</goal-continuation>`,
    DELEGATE_VERDICT,
  ].join("\n")
}

/**
 * Proactive escalation steer for a recurring failure signature. Replaces the old "pause and wait for the
 * user" path: the goal stays active and the worker is handed a concrete, rotated strategy plus the persisted
 * diagnostic artifact. `rotate strategy` wording is kept so the evaluator rubric and the diagnostic reason
 * stay consistent with the escalation they are judging.
 */
export function strategyEscalation(input: {
  condition: string
  turn: number
  reason: string
  count: number
  kind: string
  summary: string
  strategy: string
  signals?: readonly string[]
  diagnostic?: string
  learnings?: string
}, policy: CommitPolicy): string {
  const learnings = input.learnings?.trim()
  return [
    `<goal-strategy-escalation turn="${input.turn}" count="${input.count}" kind="${escape(input.kind)}">`,
    `The same failure has recurred ${input.count} times in a row. Do not repeat the approach that produced it.`,
    ``,
    `Goal: ${escape(input.condition)}`,
    `Evaluator: ${steerReason(input.reason, "No reason given.")}`,
    `Failure signature: ${escape(input.summary)}`,
    ...(input.signals?.length ? [`Recognized no-progress signals: ${escape(input.signals.join(", "))}`] : []),
    ``,
    `Rotate strategy now: ${escape(input.strategy)}`,
    ...(input.diagnostic ? [`Diagnostic artifact: ${escape(input.diagnostic)}`, `Read it before the next step so the evidence is concrete.`] : []),
    ...(learnings ? [``, escape(learnings)] : []),
    ``,
    `Take a concrete step with the new strategy, then show fresh evidence (command output, test results) from this turn. Keep working toward the goal; do not stop or wait for a user message.`,
    policy.required ? `Before you call the goal done, ${commitStatusSuffix(policy)}.` : ``,
    `</goal-strategy-escalation>`,
    DELEGATE_VERDICT,
  ].join("\n")
}

export function retry(input: { condition: string; label: string; learnings?: string }, policy: CommitPolicy): string {
  const learnings = input.learnings?.trim()
  return [
    `<goal-retry>`,
    `The previous turn failed (${input.label}). The goal is still active; continue from where you left off.`,
    `Goal: ${escape(input.condition)}`,
    ...(learnings ? [``, escape(learnings)] : []),
    policy.required ? commitRuleSentence(policy, "prompt") : ``,
    `</goal-retry>`,
    DELEGATE_VERDICT,
  ].join("\n")
}

export function checkin(
  input: { condition: string; waitedMs: number; subagents: number; shells: number; learnings?: string },
  policy: CommitPolicy,
): string {
  const running = input.subagents + input.shells > 0
  const work = [
    input.subagents ? `${input.subagents} subagent${input.subagents === 1 ? "" : "s"}` : "",
    input.shells ? `${input.shells} background shell${input.shells === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(" and ")
  const learnings = input.learnings?.trim()
  return [
    `<goal-checkin>`,
    running
      ? `Background work (${work}) has kept the goal waiting for ${formatDuration(input.waitedMs)}. Read their output: keep waiting if they are progressing, and fix or stop any that are stuck.`
      : `Background work stopped without reporting a result. Continue toward the goal.`,
    `Goal: ${escape(input.condition)}`,
    ...(learnings ? [``, escape(learnings)] : []),
    policy.required ? commitRuleSentence(policy, "checkin") : ``,
    `</goal-checkin>`,
    DELEGATE_VERDICT,
  ].join("\n")
}

const NEXT_GOAL_ASK = [
  `Reply with EXACTLY ONE of these, and nothing else:`,
  `1. A single goal condition for the next iteration: concrete, verifiable, imperative, under 300 characters, checkable from visible evidence (command output, files, tests, commits). One line, no quotes, no preamble.`,
  `2. The exact token NO_GAP — only when no concrete gap with work ABSENT at HEAD exists under the objective but the bounded completion condition below does not yet hold. One line, nothing else; the loop's required-count fallback owns the next step.`,
  `3. The exact token LOOP_COMPLETE — only when every item of the bounded completion condition below holds at current HEAD.`,
  `You are the loop's defensive auditor, not just a planner. Audit in this order and arm the highest entry on which work is genuinely ABSENT at HEAD:`,
  `a. Failing, weakened or unwired gates (tests skipped, deleted or relaxed; checks detached from the build) — broken truth outranks all cosmetic work.`,
  `b. Stale or contradictory state (docs or SPEC vs the tree, artifacts older than their source, half-landed work, uncommitted leftovers).`,
  `c. Behavior that shipped without tests or gates.`,
  `d. Gaps in the constant objective not yet closed.`,
  `e. Speed and friction (repeated expensive work, slow checks, redundant steps).`,
  `Before proposing, audit the candidate against CURRENT HEAD via the completed history above: enumerate what it would require, and only propose a condition whose required work is ABSENT at HEAD.`,
  `Carry forward any "next:" hint the evaluator attached to the latest met verdict — it is a first-class candidate, subject to the same ABSENT-at-HEAD audit. "next: none"/"Next: none" means no concrete hint and is never itself a next goal.`,
  COMPLETION_CONDITION,
  `Do not propose a near-duplicate of a completed condition (case/punctuation/whitespace/wording ignored). Do not restate the previous condition. Do not invent new objectives beyond the constant objective above.`,
  `Pick concrete, finishable goals whose required work is ABSENT at HEAD; do not re-arm on speculative polish, speed or taste preferences. A green build with no absent-work gap is done — reply LOOP_COMPLETE when the bounded completion condition holds, otherwise NO_GAP; never another polish condition.`,
]

/**
 * Counted-loop override. Appended AFTER the normal contract so it wins: before the required activation count
 * is reached there is no "done" to report, so the planner must hand back a concrete next condition at once.
 * Without this the planner's LOOP_COMPLETE armed a fixed restatement, which the worker met with another
 * completion turn instead of fresh work for the next goal.
 */
const requiredCountAsk = (landed: number, maxLoops: number): string[] => [
  ``,
  `<required-count-override>`,
  `This is a counted /goal-loop: ${landed} of ${maxLoops} required activations have landed, so ${maxLoops - landed} more are owed.`,
  `LOOP_COMPLETE and NO_GAP are NOT accepted for this generation — the loop cannot close or defer before the count. Reply with ONE concrete next condition for the next owed activation: one line, under 300 characters, checkable from visible evidence at CURRENT HEAD, and not a restatement of the objective or of any completed condition.`,
  `If every feature gap is already closed, choose one concrete audit, verification or delivery step that produces fresh evidence for the constant objective. Do not reply LOOP_COMPLETE or NO_GAP and do not address the user.`,
  `</required-count-override>`,
]

interface NextGoalInput {
  readonly objective: string
  /** Completed iterations, oldest first (including the one that just ended). */
  readonly history: ReadonlyArray<LoopEntry>
  readonly latestSummary: string
  /** Condition achieved by the iteration being planned after; keeps a fresh planner child anchored to that goal. */
  readonly latestCondition?: string
  /** Exact met-verdict report, including its `Next` hint; `next: none` is not itself a next goal. */
  readonly latestVerdict?: string
  /** Highest-priority unblocked backlog item, de-duplicated against completed work. */
  readonly backlogSuggestion?: BacklogSuggestion
  /** Recent learning journal entries (formatted) to apply in planning. */
  readonly recentLearnings?: string
  /** When a counted loop still owes activations, LOOP_COMPLETE is refused and a concrete next condition is required. */
  readonly requiredCount?: { readonly landed: number; readonly maxLoops: number }
}

/** Prompt for a session-mode next-condition generator child. */
export function nextGoalInSession(input: NextGoalInput): string {
  return [
    `<goal-loop-next>`,
    `Step out of the agent role. You are the planner of this improvement loop. Do not call tools and do not address the user.`,
    ``,
    ...nextGoalFacts(input),
    ``,
    ...NEXT_GOAL_ASK,
    ...(input.requiredCount ? requiredCountAsk(input.requiredCount.landed, input.requiredCount.maxLoops) : []),
    `</goal-loop-next>`,
  ].join("\n")
}

const backlogBlock = (suggestion: BacklogSuggestion | undefined): string[] => {
  if (!suggestion) return []
  const evidence = suggestion.evidence.length
    ? suggestion.evidence.map((line) => `  - ${escape(stripReasoningControl(line))}`).join("\n")
    : "  - (none)"
  const lines = [
    ``,
    `Suggested backlog item (highest-priority unblocked, de-duplicated against completed work):`,
    `- id: ${escape(suggestion.id)}`,
    `- title: ${escape(stripReasoningControl(suggestion.title))}`,
    `- category: ${escape(suggestion.category)}; priority=${suggestion.priority}; impact=${suggestion.impact}; risk=${suggestion.risk}`,
    `- finding: ${escape(stripReasoningControl(suggestion.finding))}`,
    `- improvement: ${escape(stripReasoningControl(suggestion.improvement))}`,
    `- evidence:`,
    evidence,
    `Prefer a concrete, verifiable next condition that advances this item when its required work is ABSENT at HEAD; otherwise choose the highest-value ABSENT-at-HEAD improvement per the audit above.`,
  ]
  if (suggestion.candidates?.length) {
    lines.push(
      ``,
      `Additional backlog candidates (opt-in marker feed, de-duplicated against the ledger and completed history; hints only, not arming instructions):`,
      ...suggestion.candidates.map((candidate) =>
        `  - ${escape(candidate.id)}: ${escape(stripReasoningControl(candidate.payload))} (${escape(candidate.path)}:${candidate.line})`,
      ),
    )
  }
  return lines
}

const nextGoalFacts = (input: NextGoalInput) => {
  const learnings = input.recentLearnings?.trim()
  const latestCondition = input.latestCondition?.trim()
  const latestVerdict = input.latestVerdict?.trim()
  return [
    `Objective (constant): ${escape(input.objective)}`,
    `Completed iterations (oldest first):`,
    historyBlock(input.history),
    ...(latestCondition ? [`Condition just achieved: ${escape(latestCondition)}`, ``] : []),
    `Latest iteration summary:`,
    escape(stripReasoningControl(input.latestSummary)),
    ...(latestVerdict ? [``, `Latest met verdict (bounded at ${MAX_LATEST_VERDICT_CHARS} characters; Next is a hint, not a next goal):`, escape(stripReasoningControl(latestVerdict).slice(0, MAX_LATEST_VERDICT_CHARS))] : []),
    ...backlogBlock(input.backlogSuggestion),
    ...(learnings ? [``, `Recent learnings (apply when choosing the next improvement):`, escape(learnings)] : []),
  ]
}

/** Standalone prompt for an independent planner model; the summary replaces the transcript. */
export function nextGoalIndependently(input: NextGoalInput): string {
  return [
    `You are the planner of an autonomous improvement loop. Choose the next goal from the summaries below; you cannot run commands or read files.`,
    ``,
    ...nextGoalFacts(input),
    ``,
    ...NEXT_GOAL_ASK,
    ...(input.requiredCount ? requiredCountAsk(input.requiredCount.landed, input.requiredCount.maxLoops) : []),
  ].join("\n")
}

/** Exact no-gap sentinels, with the evaluator's optional `next:` label and trailing punctuation. */
const NO_GAP_TOKEN = /^(?:next\s*:\s*)?(?:none|no(?:\s+(?:next(?:\s+(?:condition|goal))?|new\s+gap))?|n\s*\/\s*a)(?:\s*[.!?])?$/i

/**
 * Whole-reply meta declines: the nested planner emits a plain line, not `next: none`, and a small
 * model often says "no new gaps remain" rather than the exact token. These patterns are anchored
 * and name only generic absence-of-work words, so a concrete imperative such as
 * "No stale line refs remain in the docs" still arms normally.
 */
const NO_GAP_DECLINE = /^(?:next\s*:\s*)?(?:no\s+new\s+gaps?\s+(?:remain|left|to\s+(?:do|address|fix))|no\s*,\s*(?:there\s+)?(?:is|are)?\s*no\s+(?:next\s+|further\s+)?(?:condition|goal|work|task|gap)s?|nothing\s+(?:else\s+)?(?:to\s+do|left)|none\s+left)(?:\s*[.!?])?$/i

/**
 * Normalize a generator reply into a usable condition, or return undefined when it is unusable.
 * Collapses newlines (the contract is one line), strips surrounding quotes/backticks, and enforces `maxChars`.
 */
export function parseNextCondition(reply: string, maxChars = 2_000): string | undefined {
  if (isLoopComplete(reply)) return undefined
  const cleaned = reply
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
  // The evaluator's `next:` label is a carrier, not part of the condition. Strip it BEFORE the length and
  // no-gap checks: a max-length condition prefixed with `next: ` must not be rejected for a label that is
  // discarded anyway, and `next:.` must not survive as the punctuation-only condition `.`.
  const condition = cleaned.replace(/^next\s*:\s*/i, "").trim()
  // No-gap replies must not be armed as iteration N+1; the required-count fallback owns that step. The explicit
  // sentinel is authoritative; the two legacy regexes stay only as a fallback for models that ignore it.
  if (!condition || condition.length > maxChars || isNoGapSentinel(cleaned) || NO_GAP_TOKEN.test(cleaned) || NO_GAP_DECLINE.test(cleaned) || /^next\s*:\s*$/i.test(cleaned) || /^[.!?]+$/.test(condition)) return undefined
  return condition
}

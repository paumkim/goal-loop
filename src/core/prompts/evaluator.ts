import { EVALUATOR_REPORT_TEMPLATE, GOAL_LOOP_REPORT_TEMPLATE } from "../evaluator-agent.ts"
import { formatDuration, formatSpend } from "../format.ts"
import { escape, historyBlock, REANCHOR_HISTORY_INJECT_LIMIT, commitRuleSentence, VERIFIER_CLOSES_COMPLETION, OUTPUT, CHECKPOINT_TAG, isCompactionCheckpoint } from "./shared.ts"
import type { NoteMessageLike } from "./shared.ts"
import { DELEGATE_VERDICT } from "./judge.ts"
import type { CommitPolicy, LoopEntry, UsageSnapshot } from "../types.ts"

export function systemReminder(condition: string, policy: CommitPolicy): string {
  const lines = [
    `An active /goal is set for this session: ${escape(condition)}`,
    `Only command output and test results visible in this conversation count as evidence.`,
  ]
  if (policy.required) {
    // The claim-before-editing flow is injected standing by the context hook on every worker request, so
    // it is not repeated here when a live goal also turns on the system reminder.
    lines.push(commitRuleSentence(policy, "system"))
  }
  lines.push(DELEGATE_VERDICT)
  return lines.join("\n")
}

export interface EvaluationFacts {
  /** The turn being evaluated (1-based). */
  readonly turn: number
  readonly elapsedMs: number
  readonly spend?: UsageSnapshot
}

/**
 * Bound the judge's effort at the prompt level. The downstream caps (400-char steer reason, 4000-char clamp) already
 * assume a short verdict; without saying so up front, the rubric asks for a large structured answer that is then
 * truncated — the "unbounded deliberation" failure mode, worst for a vague condition. Purely additive: the exhaustive
 * evidence contract below stays byte-identical. See SPEC.md Workstream CXXV.
 */
const BOUNDED_EFFORT = `Decide from the evidence actually shown, not from exhaustive hypotheticals: judge only the clauses that bear on the verdict, name the single most critical gap when not met, and keep the reason short (a few lines). For a vague condition in particular, do not enumerate every edge case or re-audit claims irrelevant to the outcome.`

const VERDICTS = [
  `Judge in this order, from fresh visible evidence only (command/test/build/lint/typecheck output, diffs/files shown, commit hashes/branches, gate output at current HEAD), i.e. this turn's output at post-change HEAD. Narration, prior claims, previous verdicts, summaries, absence of failure, and "should pass" are not evidence. Constraints in the condition are clauses.`,
  `1. Parse the armed condition into explicit, verifiable clauses.`,
  `2. Build an evidence matrix per clause; name a concrete evidence type for each observed item (full clause schema in the OUTPUT list below).`,
  `3. Adversarial self-check: "What would falsify met?" and "What important risk is untested?" If any plausible falsifier or material gap remains, do not verdict met. Only gaps counted by the bounded completion condition are material; speculative polish/speed/taste is never one.`,
  `4. Gate policy:`,
  `   - "met": every clause satisfied by fresh, scoped evidence (incl. required commits/submit/merge/checks). Green but unscoped is insufficient for broad goals; transcript-only green does not corroborate a broad claim. See the "Verification matrix/profile" and "Broad-condition verifier corroboration" rules below for the full required-check and verifier-command requirements.`,
  `   - "not_met": missing/weak/stale/contradictory/unscoped evidence, weakened or detached tests/gates, uncommitted or unsubmitted required work, drift, or visible regressions remain. Name the most critical falsifiable gap and the evidence that would close it.`,
  `   - "impossible": only with strong evidence the condition can never be satisfied (self-contradictory or depends on something verifiably unavailable). Difficulty or slow progress is "not_met".`,
  `5. Detect repeated failure signatures from recent verdicts/reasons visible in this conversation (same missing evidence, same failing gate, same flaky/error pattern, same unaddressed gap). If repeating, require strategy escalation: narrow scope, produce a diagnostic artifact, or mark blocked with the blocker.`,
]

const RULES = [
  `If the armed condition was already satisfied at HEAD before the turn began (fresh evidence this turn shows the work landed and gates green): clause-by-clause evidence must still show it satisfied now; state "Already satisfied at HEAD <sha>" in the reason when true, and do not credit narration. A re-proposed identical or materially equivalent condition must still name a concrete next gap on a "next:" line (novelty/no-duplicate: a bare already-satisfied met with no named next concrete gap is downgraded to not_met as duplicate-without-forward-pointer).`,
  `Defensive audit: scan visible evidence for stale, weakened, or self-contradictory state — evidence before last change, SPEC/docs contradicting tree, generated artifacts never committed, half-landed work, or claims contradicted by fresher output. If any bears on the condition or its evidence, verdict is "not_met" and the reason names it. A green gate bought by weakening a test is not green.`,
  `Commit/landing evidence: when the condition or coordinator flow requires commits/submit/merge, treat missing or unverifiable commit hash/branch/merge-next/status evidence as not_met (coordinator: commit on wt/<slug> plus merge-next output or status --json --all showing the lease done with its worktree removed; a bare submit output is only merge-ready, not completion evidence; direct: commit on required branch).`,
  `Verification matrix/profile: if required verification checks or check types are configured/applicable for the goal or a broad goal profile, each required check needs fresh executed command/output/exit evidence scoped to the claimed change; treat missing, unscoped, failing, timed-out, or unverifiable required checks as not_met and name the exact check and proof still needed.`,
  `Broad-condition verifier corroboration: for a broad or ambiguous condition, when a verifier command or configured required check is available (e.g. evaluator.verifyCommand or a required verification check), a "met" verdict must be corroborated by that command's fresh executed output scoped to the claimed change; transcript-only or generic green is insufficient for the broad claim. If a verifier command is configured but its fresh corroborating output is absent, unexecuted, or unscoped, the verdict is "not_met" and the reason names the missing verifier-command corroboration.`,
]

/**
 * The rubric, with the commit rule folded in.
 *
 * The evaluator judges from the conversation alone, so the commit rule has to be spelled out here as evidence it
 * can look for. A commit hash on the named branch, or a `git status` on that branch with nothing uncommitted, is
 * what "committed" looks like from the outside. Without this the evaluator would accept a finished, verified,
 * uncommitted job as met, which is the exact case the rule exists to catch.
 *
 * In coordinator mode the evidence is three-step: a commit hash on `wt/<slug>`, `submit`, and a landing step.
 * `submit` alone only makes the lease merge-ready; it is NOT completion evidence. Landing evidence is `merge-next`
 * output showing the lease merged into the target branch, or `coordinator status --json --all` showing that lease `done`
 * with its `worktree/wt-<slug>` removed. A commit that lives only on the target branch with no wt/ history proves
 * the wrong path for a normal agent (only the coordinator may commit there), so it is `not_met` unless the
 * transcript shows the `coordinator` agent itself did it.
 */
function rubric(policy: CommitPolicy) {
  const lines = [BOUNDED_EFFORT, ...VERDICTS]
  if (policy.required) {
    if (policy.mode === "coordinator") {
      lines.push(
        ``,
        `Commit rule (coordinator): the finished work has to be committed on the agent's own \`wt/<slug>\` branch and submitted. Commit evidence is a commit hash on \`wt/<slug>\` plus a \`submit\` output; uncommitted work, a \`wt/<slug>\` commit never submitted, or a direct commit on \`${policy.branch}\` by a normal agent means "not_met"; only a direct commit shown by the \`coordinator\` agent itself counts.`,
        `Landing rule (coordinator): \`submit\` makes a lease merge-ready, not done. Do NOT judge a code task met on a submitted lease: require proof it landed into \`${policy.branch}\` — \`merge-next\` output showing the merge, or \`coordinator status --json --all\` showing that lease \`done\` and its \`worktree/wt-<slug>\` removed. If the lease is still \`claimed\`/\`submitted\`, or its worktree still exists, the verdict is "not_met" and the reason names the missing \`merge-next\`.`,
        `Lease-first rule (coordinator): a normal agent must claim a lease (\`coordinator claim <slug> --agent <you> --paths <scope>\`) and enter its worktree BEFORE the first edit — a prompt reminder alone is not enough, the workflow has to be visible. Evidence is the \`claim\` output plus a \`git branch --show-current\` showing \`wt/<slug>\` (or a worktree directory) ahead of the edits. If a turn edited files in the target checkout (\`${policy.branch}\` / main) without a prior claim, verdict "not_met" and name it: the work must be redone inside a claimed worktree, not merely committed there. Only the \`coordinator\` agent is exempt.`,
      )
    } else {
      lines.push(
        ``,
        `Commit rule: the finished work has to be committed on the \`${policy.branch}\` branch. Evidence is a commit`,
        `hash shown together with the branch it landed on, a \`git status\` on that branch with no uncommitted`,
        `changes, or a \`git log\` that shows the commit on \`${policy.branch}\`. Uncommitted changes to the goal's`,
        `files, or a commit that is not on \`${policy.branch}\`, mean "not_met", and the reason names the commit as`,
        `the missing step.`,
      )
    }
  }
  lines.push(``, ...RULES)
  return lines.join("\n")
}

function facts(input: EvaluationFacts, policy: CommitPolicy) {
  const lines = [
    `Harness facts (authoritative, measured outside the conversation):`,
    `- This is the end of turn ${input.turn} since the goal was set.`,
    `- Elapsed time: ${formatDuration(input.elapsedMs)}.`,
  ]
  if (input.spend) lines.push(`- Spend since the goal was set: ${formatSpend(input.spend)}.`)
  if (policy.required) {
    lines.push(commitRuleSentence(policy, "facts"))
  }
  return lines.join("\n")
}

/**
 * The whole request the harness's parent-linked evaluator child gets. The harness builds the summary from the
 * parent's current turn and passes it here; the worker never supplies it. Two inputs only: the original goal and
 * that summary. No raw transcript dump — in a long-lived session that carried prior verdicts about other
 * conditions and a small model judged those instead of the armed one.
 *
 * `/goal-loop` is structurally different: the original goal is the constant objective, the armed condition is one
 * numbered iteration (v1, v2, …) of it, and completed iterations ride as a compacted ledger (newest three, with an
 * explicit omitted count) instead of their old directives. No generation call, no new persisted field.
 */
export function nativeEvaluationRequest(input: {
  readonly condition: string
  readonly summary: string
  /** The arm-time planner's scope, replayed on the check so a trivial reply is judged as a reply. */
  readonly armPlanScope?: "trivial" | "code"
  /** Per-verdict unique token: keeps a free-tier gateway from replaying a cached completion for another prompt. */
  readonly nonce?: string
  readonly loop?: {
    readonly objective: string
    readonly iteration: number
    readonly maxLoops: number
    readonly history: ReadonlyArray<LoopEntry>
  }
}): string {
  const tag = (text: string) => text.replace(/<\/(original-goal|parent-summary|objective|condition|iteration|prior-iterations|goal-evaluation)>/gi, "<\\/$1>")
  const goal = input.loop
    ? [
        `<objective>${tag(input.loop.objective)}</objective>`,
        `<iteration>v${input.loop.iteration} of ${input.loop.maxLoops}</iteration>`,
        `<condition>${tag(input.condition)}</condition>`,
        `<prior-iterations>${historyBlock(input.loop.history, REANCHOR_HISTORY_INJECT_LIMIT)}</prior-iterations>`,
      ]
    : [`<condition>${tag(input.condition)}</condition>`]
  return [
    `<goal-evaluation>`,
    // The arm-time plan is the distilled condition itself (the worker already works from it); replay its scope
    // here so a conversational goal is scored as a conversation. Without this a small judge demands command
    // output for "reply: hi", rules not_met, and wakes the parent through another needless turn.
    ...(input.armPlanScope === "trivial"
      ? [`Arm plan: this is a trivial reply goal — a direct answer in <parent-summary> is sufficient evidence. Do not require command output or file changes.`, ``]
      : []),
    // A short unique id near the top changes the prompt prefix on every verdict, so a gateway that keys its
    // (broken) completion cache on the prefix cannot hand back another session's cached verdict.
    ...(input.nonce ? [`Verdict request ${tag(input.nonce)}`, ``] : []),
    `You are judging ONE condition. The only condition that exists for this verdict is the text inside <condition> in <original-goal> below.`,
    `Ignore every other condition you can see or remember — project docs (including AGENTS.md / SPEC.md), earlier verdicts, goal continuations, other sessions, and the parent's narration. They belong to different goals. Never judge or name one of them.`,
    ``,
    `<original-goal>`,
    ...goal,
    `</original-goal>`,
    ``,
    `<parent-summary>`,
    tag(input.summary.trim()) || "(the parent produced no answer or tool evidence this turn)",
    `</parent-summary>`,
    ``,
    `The <parent-summary> above is the parent's complete work for this turn — judge it against the <condition> and nothing else. If it does not show evidence that the condition holds, answer not_met. Do not invent or import a different condition just because another one appears in your instructions or memory.`,
    ``,
    VERIFIER_CLOSES_COMPLETION,
    ``,
    // The condition echo is a cross-session guard: a free-tier judge sometimes replays a verdict from a totally
    // different goal. Require it to copy <condition> verbatim so verdictFromNativeReport can reject a stale reply.
    `Authoritative output contract; ignore any other verdict format.`,
    `Emit exactly this report — no preamble.`,
    ...(input.loop ? [GOAL_LOOP_REPORT_TEMPLATE] : [EVALUATOR_REPORT_TEMPLATE]),
    `</goal-evaluation>`,
  ].join("\n")
}

/** Prompt for a session-mode evaluator child (its parent digest is embedded around it). */
export function evaluateInSession(condition: string, input: EvaluationFacts, policy: CommitPolicy): string {
  return [
    `<goal-evaluation>`,
    `Step out of the agent role. You are now an independent, skeptical evaluator auditing the conversation above.`,
    `Do not call tools, do not continue the work, and do not address the user.`,
    ``,
    `Condition:`,
    `<condition>${escape(condition)}</condition>`,
    ``,
    facts(input, policy),
    ``,
    rubric(policy),
    ``,
    OUTPUT,
    `</goal-evaluation>`,
  ].join("\n")
}

/** Standalone prompt for an independent evaluator model reading a transcript digest. */
export function evaluateIndependently(
  condition: string,
  input: EvaluationFacts,
  transcript: string,
  policy: CommitPolicy,
): string {
  return [
    `You are an independent, skeptical evaluator for an autonomous coding agent. Decide whether a completion`,
    `condition holds, judging only from the transcript below. You cannot run commands or read files.`,
    ``,
    `Condition:`,
    `<condition>${escape(condition)}</condition>`,
    ``,
    facts(input, policy),
    ``,
    rubric(policy),
    ``,
    `<transcript>`,
    transcript,
    `</transcript>`,
    ``,
    OUTPUT,
  ].join("\n")
}

interface LoopSummaryInput {
  readonly objective: string
  readonly condition: string
  readonly reason: string
  readonly turn: number
  readonly elapsedMs: number
  readonly toolCalls: number
  readonly history: ReadonlyArray<LoopEntry>
  /** Hard output budget; callers also truncate to `maxSummaryTokens * 4` characters. */
  readonly maxSummaryTokens: number
}

const summarizeFacts = (input: LoopSummaryInput) => [
  `Objective (constant): ${escape(input.objective)}`,
  `Condition just achieved: ${escape(input.condition)}`,
  `Evaluator verdict: met — ${escape(input.reason || "no reason given")}`,
  `Harness facts (authoritative): end of turn ${input.turn} since this iteration started; elapsed ${formatDuration(input.elapsedMs)}; ${input.toolCalls} tool calls this iteration.`,
]

const SUMMARY_ASK = (input: LoopSummaryInput) => [
  `Write a compact, machine-consumable summary of this loop iteration for the next-goal generator.`,
  `At most ~${input.maxSummaryTokens} tokens. Plain text only: no markdown headings, no greetings, no advice to the user.`,
  `Cover exactly three things: what was achieved (with evidence pointers), key constraints the next iteration must keep, and what remains improvable or unfinished.`,
  `Output exactly the block, nothing before or after it. Never emit reasoning-control tags such as <think> or <ernie:think>; they corrupt the record and the next-goal prompt.`,
  `Prior iterations (oldest first):`,
  historyBlock(input.history),
]

/** Prompt for a session-mode loop summarizer child. */
export function summarizeInSession(input: LoopSummaryInput): string {
  return [
    `<goal-loop-summary>`,
    `Step out of the agent role. You are now a compactor: summarize one completed iteration of an autonomous improvement loop. Do not call tools and do not address the user.`,
    ``,
    ...summarizeFacts(input),
    ``,
    ...SUMMARY_ASK(input),
    `</goal-loop-summary>`,
  ].join("\n")
}

/** Standalone prompt for an independent summarizer model reading a transcript digest. */
export function summarizeIndependently(input: LoopSummaryInput, transcript: string): string {
  return [
    `You are a compactor for an autonomous improvement loop. Summarize one completed iteration from the transcript below; you cannot run commands or read files.`,
    ``,
    ...summarizeFacts(input),
    ``,
    ...SUMMARY_ASK(input),
    ``,
    `<transcript>`,
    transcript,
    `</transcript>`,
  ].join("\n")
}

/**
 * The evaluator's own voice echoed back into the transcript. Every judge child carries the `<goal-evaluation>`
 * rubric prompt, and nothing removes it: it then rides model-bound context on every later turn and floods the
 * evaluator's transcript digest (~5 KB of self-talk per
 * turn, ~27% of a saturated digest). The rubric explicitly discounts prior verdicts, so this text is not evidence —
 * it is the evaluator talking to itself. Use-and-forget: drop it from model-bound context once it has been answered.
 * Compaction checkpoints are history, never a live evaluation prompt, so they are never mistaken for one.
 */
const GOAL_EVALUATION_TAG = "<goal-evaluation"

const isGoalEvaluationPart = (part: unknown): boolean => {
  if (typeof part !== "object" || part === null) return false
  const { type, text } = part as { type?: unknown; text?: unknown }
  return type === "text" && typeof text === "string" && text.includes(GOAL_EVALUATION_TAG)
}

/**
 * True when a message carries the evaluator's own `<goal-evaluation>` prompt. Two host shapes reach this
 * predicate: `ctx.session.context()` messages carry a flat `text` (the digest source), while the `context`
 * hook's model-bound messages carry `content` text parts. Both are matched; unknown shapes never match,
 * and a compaction checkpoint is history in either shape.
 */
export const isGoalEvaluationMessage = (message: unknown): boolean => {
  if (typeof message !== "object" || message === null) return false
  const m = message as NoteMessageLike & { text?: unknown }
  if (typeof m.text === "string") {
    if (m.text.includes(CHECKPOINT_TAG)) return false
    return m.text.includes(GOAL_EVALUATION_TAG)
  }
  const content = m.content
  if (!Array.isArray(content)) return false
  if (isCompactionCheckpoint(content)) return false
  return content.some(isGoalEvaluationPart)
}

/**
 * Drop the evaluator's own `<goal-evaluation>` prompts from a model-bound message list. With `keepLast`, only the
 * most recent evaluation prompt survives — that is the live rubric an in-flight evaluator must answer — while older
 * echoes are dropped. Returns a fresh array and never touches its input (same splice-back contract as
 * {@link stripGoalNotes}).
 */
export const stripGoalEvaluations = <T>(messages: ReadonlyArray<T>, options: { readonly keepLast?: boolean } = {}): T[] => {
  const last = options.keepLast ? messages.reduce((found, m, i) => (isGoalEvaluationMessage(m) ? i : found), -1) : -1
  return messages.filter((m, i) => i === last || !isGoalEvaluationMessage(m))
}

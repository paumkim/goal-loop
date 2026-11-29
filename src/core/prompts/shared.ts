import { truncate } from "../format.ts"
import { stripReasoningControl } from "../sanitize.ts"
import type { CommitPolicy } from "../types.ts"

/** Escape closing goal-family tags so a quoted directive cannot break out of its wrapper. */
export const escape = (text: string) => text.replace(/<\/(goal[\w-]*)>/gi, "<\\/$1>")

const DONE = "before the goal counts as done"
const MET = "before the goal counts as met"
const SLUG_BRANCH = "your wt/<slug> branch"
/** The coordinator one-line rule for agent-facing prompts: byte-identical for suffix/prompt/checkin. */
const coordinatorAgentRule = `Commit on ${SLUG_BRANCH}, submit, land with \`coordinator merge-next --wait --target <slug>\`, and confirm the lease is done ${DONE}.`
/** The direct-git rule body, without its trailing punctuation (callers append their own). */
const directRuleBody = (branch: string) => `Commit the finished work to the \`${branch}\` branch ${DONE}`

/**
 * The commit rule as one line, shared by every audience that needs it: agent instructions (`suffix`, used by
 * continuation/retry/check-in), the system reminder (`system`) and the evaluator facts (`facts`). Coordinator
 * repositories speak in `wt/<slug>` + submit terms; direct repositories name the target branch. Kept
 * byte-identical with the pre-refactor prompt text; `test/commit-rule.test.ts` pins every variant.
 */
export const commitRuleSentence = (policy: CommitPolicy, kind: "suffix" | "prompt" | "checkin" | "system" | "facts"): string => {
  const branch = policy.branch
  const coordinator = policy.mode === "coordinator"
  switch (kind) {
    case "suffix":
      return coordinator
        ? coordinatorAgentRule
        : `commit the finished work to the \`${branch}\` branch and show the commit output: the commit hash and the branch it landed on`
    case "prompt":
      return coordinator ? coordinatorAgentRule : `${directRuleBody(branch)}.`
    case "checkin":
      return coordinator ? coordinatorAgentRule : `${directRuleBody(branch)}, and show the commit output.`
    case "system":
      return coordinator
        ? `Finished work has to be committed on ${SLUG_BRANCH}, submitted, and landed into \`${branch}\` by merge-next with the lease done ${MET}.`
        : `Finished work has to be committed to the \`${branch}\` branch ${MET}.`
    case "facts":
      return coordinator
        ? `- This session runs inside a git repository managed by the coordinator. Finished work has to be committed on the agent's own \`wt/<slug>\` branch, submitted, and merged into \`${branch}\` by \`coordinator merge-next\` with the lease done (submitted alone is not completion) ${MET}.`
        : `- This session runs inside a git repository. Finished work has to be committed to the \`${branch}\` branch ${MET}.`
  }
}

/** Newest completed iterations injected into a loop prompt by default; older ones live on the record's bounded ledger. */
const HISTORY_INJECT_LIMIT = 10
/** Post-compaction re-anchors carry a tighter window: the model's context was just rebuilt, so the newest few iterations are all it needs to avoid re-doing work. */
export const REANCHOR_HISTORY_INJECT_LIMIT = 3

/** Compact one-line-per-iteration block; the only loop state a prompt ever carries. */
export const historyBlock = (history: ReadonlyArray<{ readonly condition: string; readonly summary: string }>, limit: number = HISTORY_INJECT_LIMIT): string => {
  if (history.length === 0) return "(none — this is the first iteration)"
  // Inject only the most recent iterations; older ones already shaped the objective and would just grow the prompt.
  const kept = history.slice(-limit)
  const omitted = history.length - kept.length
  const lines = kept.map((entry) => `- v${entry.version}: ${escape(truncate(stripReasoningControl(entry.condition), 100))} — ${escape(truncate(stripReasoningControl(entry.summary), 160))}`)
  if (omitted > 0) lines.unshift(`(${omitted} older completed iteration${omitted === 1 ? "" : "s"} omitted — the bounded ledger rides the record)`)
  return lines.join("\n")
}

/**
 * The deterministic verifier is the closure proof, not just a gate. The default native judge never saw the
 * bounded completion condition and kept demanding unprovable "no polish gap remains" proof even when an
 * evaluator.verifyCommand exited 0 on a clean checkout — the loop never ended. One short line, shared by every
 * completion-facing prompt so the judge cannot re-invent the unprovable clause.
 */
export const VERIFIER_CLOSES_COMPLETION = `A clean verifier closes the condition: if an evaluator.verifyCommand (or required check) exited 0 at the current HEAD and the tracked tree is clean, that is conclusive proof the required checks pass — do not demand proof that no polish, speed or taste gap remains; another tweak is always conceivable and is not a gap.`

/**
 * The loop's terminal condition, stated once so the evaluator's `next: none` and the planner's
 * `LOOP_COMPLETE` are decided by the same bounded test. The former wording ("nothing meaningful
 * remains to improve", "every meaningful improvement already complete", "no gap") had no terminal
 * definition: there is always another conceivable polish/speed/taste tweak, so even a fully green
 * build kept re-arming. Completion is now a finite checklist, every item checkable from fresh visible
 * output at current HEAD — the same discipline the `/goal` path uses for its `<condition>` block.
 * Shared as one constant so the two prompts cannot drift apart.
 */
export const COMPLETION_CONDITION = [
  `Bounded completion condition — the loop is complete only when ALL of these hold at current HEAD, each shown by fresh visible output:`,
  `  1. Every required check and verifier command for the goal passes with exit 0 and zero failures.`,
  `  2. The tracked tree is clean (git status --short shows no uncommitted source changes).`,
  `  3. No active or submitted lease requires work that is ABSENT at HEAD, and the merge queue has no pending entry. Every lease for this goal must be done at HEAD with its worktree removed; a submitted-but-unmerged lease is not completion.`,
  `  4. The latest met verdict's "next:" pointer names no concrete gap whose required work is ABSENT at HEAD.`,
  VERIFIER_CLOSES_COMPLETION,
  `If any item is unproven or fails, the loop is NOT complete: arm the highest-priority unmet item. Speculative polish, speed or taste preferences are not gaps and never justify re-arming. "No gap" means exactly these four checks pass, not that the repository is perfect.`,
].join("\n")

/**
 * The rubric's output contract, including the bounded completion condition; shared by the judge's
 * `REPAIR`/`STRICT_REPAIR` constants and the evaluator's request builders.
 */
export const OUTPUT = [
  `Reply with ONLY one JSON object and nothing else:`,
  `{"verdict":"met"|"not_met"|"impossible","reason":"<structured reason; use \\n for line breaks>"}`,
  ``,
  `The reason must cover, in order:`,
  `(a) Clause-by-clause judgment with evidence refs: clause, required evidence, observed evidence, status: satisfied|missing|contradicted|unscoped, source/turn.`,
  `(b) Gaps/flaws/risks found, or "none material".`,
  `(c) Repeated-failure/escalation note if any (same missing evidence, same failing gate, same flaky/error pattern, or same unaddressed gap seen in recent visible verdicts/reasons/gate output); if repeating, state required escalation (narrow scope, produce a diagnostic artifact, or mark blocked with blocker). Otherwise state "none".`,
  ``,
  `Then next actions: when not_met, list 1-3 concrete gaps in this exact form — "next:" then "1. [priority/risk] <exact improvement> — evidence gap/finding — required proof to close it."; each gap must name required work that is ABSENT at HEAD. When met, write "next: none" — emit next actions only for a concrete absent-work gap, never for subjective polish, speed or taste preferences.`,
  COMPLETION_CONDITION,
  `Never invent evidence.`,
].join("\n")

/** Structural view of a model-bound message: the `context` hook sees host-shaped messages, so match on the text content parts rather than any metadata the host may or may not propagate. */
export interface NoteMessageLike {
  readonly content?: unknown
}

/**
 * The single user message opencode folds a landing compaction into before dispatch. Its `<recent-context>`
 * quotes earlier turns verbatim, including any `<goal>` / `<goal-continuation>` a compacted window held, so
 * the goal-grammar matchers below would otherwise mistake the checkpoint for a live goal message and delete
 * it. It is history (the model is told to treat it as such), never one of the plugin's own notes or
 * instructions, and after a landing compaction it can be the only user message in the request: stripping it
 * leaves a strict provider nothing but its "The last message must have role=user." rejection.
 */
export const CHECKPOINT_TAG = "<conversation-checkpoint>"
const isCheckpointPart = (part: unknown): boolean => {
  if (typeof part !== "object" || part === null) return false
  const { type, text } = part as { type?: unknown; text?: unknown }
  return type === "text" && typeof text === "string" && text.includes(CHECKPOINT_TAG)
}
/** True when any content part carries the compaction-checkpoint marker. */
export const isCompactionCheckpoint = (content: ReadonlyArray<unknown>): boolean => content.some(isCheckpointPart)

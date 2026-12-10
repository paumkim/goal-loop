import { truncate } from "../ui/format.ts"
import { stripReasoningControl } from "../ui/sanitize.ts"
import type { CommitPolicy } from "../foundation/types.ts"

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
 * byte-identical with the pre-refactor prompt text; `test/core/commit-rule.test.ts` pins every variant.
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

/** Newest evaluated turns injected into a prompt by default; older ones live on the record's bounded ledger. */
const HISTORY_INJECT_LIMIT = 10

/** Compact one-line-per-verdict block; the only evaluated-turn history a prompt ever carries. */
export const historyBlock = (history: ReadonlyArray<{ readonly condition: string; readonly summary: string }>, limit: number = HISTORY_INJECT_LIMIT): string => {
  if (history.length === 0) return "(none yet)"
  // Inject only the most recent verdicts; older ones already shaped the goal and would just grow the prompt.
  const kept = history.slice(-limit)
  const omitted = history.length - kept.length
  const lines = kept.map((entry) => `- ${escape(truncate(stripReasoningControl(entry.condition), 100))} — ${escape(truncate(stripReasoningControl(entry.summary), 160))}`)
  if (omitted > 0) lines.unshift(`(${omitted} older evaluated turn${omitted === 1 ? "" : "s"} omitted — the bounded ledger rides the record)`)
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
 * The terminal condition shared by the completion-facing prompts, so the evaluator cannot re-invent an
 * unprovable clause. The former wording ("nothing meaningful remains to improve", "every meaningful
 * improvement already complete", "no gap") had no terminal definition: there is always another
 * conceivable polish/speed/taste tweak, so even a fully green build stayed under review. Completion is
 * now a finite checklist, every item checkable from fresh visible output at current HEAD.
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

/** Tag wrapping verbatim earlier turns inside a compaction checkpoint. */
export const RECENT_CONTEXT_TAG = "<recent-context>"
const RECENT_CONTEXT_CLOSE = "</recent-context>"
// A `<recent-context>` body, closed or truncated at the checkpoint's end; never spans past `</conversation-checkpoint>`.
const RECENT_CONTEXT_RE = /<recent-context>[\s\S]*?(?:<\/recent-context>|(?=<\/conversation-checkpoint>)|$)/g
const EMPTY_RECENT = `${RECENT_CONTEXT_TAG}\n${RECENT_CONTEXT_CLOSE}`

/**
 * A compaction checkpoint carries `<summary>` (e.g. a reset recap) plus `<recent-context>` quoting earlier
 * turns verbatim. Reset/context-clear wants a lightweight next turn, so drop the verbatim history while
 * keeping the checkpoint message itself valid (strict providers need a trailing user message) and the
 * `<summary>` intact. Pure: returns a new array; unknown shapes are passed through untouched.
 */
export const trimCheckpointRecent = <T>(messages: ReadonlyArray<T>): T[] =>
  messages.map((message) => {
    if (typeof message !== "object" || message === null) return message
    const content = (message as { content?: unknown }).content
    if (!Array.isArray(content)) return message
    if (!isCompactionCheckpoint(content)) return message
    const trimmed = content.map((part) => {
      if (typeof part !== "object" || part === null) return part
      const textPart = part as { type?: unknown; text?: unknown }
      if (textPart.type !== "text" || typeof textPart.text !== "string") return part
      if (!textPart.text.includes(RECENT_CONTEXT_TAG)) return part
      return { ...(part as object), text: textPart.text.replace(RECENT_CONTEXT_RE, EMPTY_RECENT) }
    })
    return { ...(message as object), content: trimmed } as T
  })

/** Opening line of the watcher report wake (`workWakeText` in the plugin layer); the anchor itself carries no layer info. */
export const WORK_WAKE_PREFIX = "Work loop wake:"
/** The recap state line every genuine wake carries; a quoted wake without it is not an anchor. */
const WORK_WAKE_RECAP_MARKER = "STATE: work loop armed"

/**
 * True when a message part is a genuine work-loop wake: it opens with the wake prefix and carries the
 * recap state line. The prefix alone would anchor on a user's paste; the recap marker alone would
 * anchor on a compaction checkpoint quoting the wake — checkpoint parts never anchor. A flat `text`
 * field (the injected-message shape) counts like a text part.
 */
const isWorkWakeText = (text: unknown): text is string =>
  typeof text === "string" && text.startsWith(WORK_WAKE_PREFIX) && text.includes(WORK_WAKE_RECAP_MARKER)

/** The last message that is a genuine work-loop wake, or undefined when the history holds none. */
const isWorkWakeMessage = (message: unknown): boolean => {
  if (typeof message !== "object" || message === null) return false
  const record = message as { role?: unknown; content?: unknown; text?: unknown }
  if (record.role !== undefined && record.role !== "user") return false
  if (isWorkWakeText(record.text)) return true
  const content = record.content
  if (!Array.isArray(content) || isCompactionCheckpoint(content)) return false
  return content.some((part) => {
    if (typeof part !== "object" || part === null) return false
    return isWorkWakeText((part as { text?: unknown }).text)
  })
}

/**
 * Drop every message before the last genuine work-loop wake. The wake replaces host compaction: its
 * recap is the carried context from that message onward, so earlier history stops riding the request
 * while the on-disk transcript is untouched. The anchor is derived from the messages themselves —
 * no armed mark to lose on a plugin reload or clear in a prompt-hook race. Pure: returns a new
 * array; unknown shapes and wake-less histories pass through untouched.
 */
export const sliceFromLastWorkWake = <T>(messages: ReadonlyArray<T>): T[] => {
  let wakeIndex = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (isWorkWakeMessage(messages[index])) {
      wakeIndex = index
      break
    }
  }
  return wakeIndex > 0 ? messages.slice(wakeIndex) : messages.slice()
}

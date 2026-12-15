import { isOpencodeCliCondition, opencodeCliGuide } from "../../core/ui/opencode-cli.ts"
import { elideAtWordBoundary, formatDuration } from "../../core/ui/format.ts"
import { escape, commitRuleSentence } from "../../core/prompts/shared.ts"
import { DELEGATE_VERDICT, isFuzzyCondition } from "../../core/prompts/judge.ts"
import type { CommitPolicy } from "../../core/foundation/types.ts"

/**
 * Bound an evaluator reason before it rides a session steer. A verbose verdict repeated verbatim every turn is pure
 * context bloat; short reasons are returned byte-identical and the fallback keeps its original meaning.
 */
const MAX_STEER_REASON_CHARS = 400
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
    `Landing is part of the task, not optional: \`${bin} land --wait\` submits, merges, and verifies in one uninterrupted flow. Do not end the turn after submit.`,
    `Run \`(cd <worktree> && ${bin} land --wait)\`; it submits the lease, merges it from the main repo, and prints the lease status.`,
    `\`merge-next --wait\` blocks in place when another agent is ahead or a merge is active, then automatically takes this lease when it reaches the FIFO head. No \`goal_standby\`, no ending the turn, no \`NOT MERGE HEAD\`/\`MERGE HEAD\` branches, no merge-status pre-check, no \`first and only action\` message, and no agent message is needed.`,
    `If \`${target}\` moved while you worked, \`merge-next --wait\` rebase \`wt/<slug>\` onto \`${target}\`, re-runs the checks, and retries. A submitted lease is only merge-ready, not done.`,
    `Report completion only when \`${bin} status --json --all\` shows the lease done and \`worktree/wt-<slug>\` is gone.`,
    `Never commit to ${target}/main directly.`,
  ].join("\n")
}

/**
 * The standing-approvals block injected into worker requests when the project carries any.
 * One header line plus one line per grant, then the write-back line that keeps the loop
 * closed when the user grants a new one mid-session. The list is already capped by the
 * approvals store, so this never grows past a handful of lines.
 */
export function standingApprovalsBlock(approvals: readonly string[]): string {
  return [
    `Standing approvals (already granted by the user; do not ask again):`,
    ...approvals.map((approval) => `- ${approval}`),
    `When the user grants a new one, append a line to \`.goal-loop/approvals.md\`.`,
  ].join("\n")
}

export function commitStatusSuffix(policy: CommitPolicy): string {
  if (!policy.required) return ""
  return commitRuleSentence(policy, "suffix")
}

/**
 * First turn: the condition itself is the directive. `planned` marks a condition distilled by the arm-time planner:
 * the condition is already self-contained, so the heuristic fuzzy / opencode-cli / coordinator essays are skipped
 * entirely — that bloat is what the planner removes.
 */
export function directive(condition: string, policy: CommitPolicy, planned = false): string {
  const lines: string[] = [
    `<goal>`,
    escape(condition),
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

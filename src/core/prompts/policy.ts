import type { CommitPolicy } from "../foundation/types.ts"

/**
 * The coordinator flow injected into every worker request in a coordinator repo, so the
 * claim-before-edit rule is present whether or not any goal is armed. Exported as one home so the
 * standing activation rule and any kickoff directive cannot drift apart.
 */
export function coordinatorFlow(policy: Extract<CommitPolicy, { state: "coordinator" | "unknown-head-coordinator" }>): string {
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
    `Coordinator repo. Claim only when you are about to change files in the repo, before the first edit: run \`${bin} claim <goal-slug> --agent <you> --paths <scope>\`. A greeting, question or read-only check needs no claim.`,
    `Derive the slug from the goal, then \`cd <worktree>\` and work only there, commit on your wt/<slug> branch.`,
    `Once claimed, landing is part of the task, not optional: \`(cd <worktree> && ${bin} land --wait)\` submits, merges, and verifies in one uninterrupted flow. Do not end the turn after submit. It blocks in place when another agent is ahead or a merge is active, then takes this lease at FIFO head; no standby, no merge-status pre-check, no agent message.`,
    `If \`${target}\` moved while you worked, \`merge-next --wait\` rebase \`wt/<slug>\` onto \`${target}\`, re-runs the checks, and retries. A submitted lease is only merge-ready, not done. Refactor semantic conflicts instead of using --force or scope widening; merge-next blocks them until fixed.`,
    `Report completion only when \`${bin} status --json --all\` shows the lease done and \`worktree/wt-<slug>\` is gone. Never commit to ${target}/main directly.`,
  ].join("\n")
}

/**
 * The commit rule injected into requests in a plain git repository (no coordinator): the
 * finished work is committed on the target branch before it counts as done. The policy is
 * resolved once at setup; this only states it.
 */
export function directCommitRule(policy: CommitPolicy): string {
  return `Commit rule: the working directory is a git repository. Before reporting done, commit the finished work to the \`${policy.branch}\` branch and show the commit output (hash and branch). Work that is done but uncommitted is not done.`
}

/**
 * The standing commit text for a resolved policy, or undefined when the rule is off. One place
 * maps lifecycle state to prompt, so the hook only decides whether to inject.
 */
export function standingCommitPolicy(policy: CommitPolicy): string | undefined {
  if (policy.state === "coordinator") return coordinatorFlow(policy)
  if (policy.state === "direct" || policy.state === "unborn") return directCommitRule(policy)
  return undefined
}

/**
 * The standing-approvals block injected into worker requests when the project carries any:
 * the user's already-granted actions, so a fresh or compacted session stops re-asking.
 */
export function standingApprovalsBlock(approvals: readonly string[]): string {
  return [
    `Standing approvals (already granted by the user; do not ask again):`,
    ...approvals.map((approval) => `- ${approval}`),
    `When the user grants a new one, append a line to \`.goal-loop/approvals.md\`.`,
  ].join("\n")
}

/**
 * The standing output rule injected into every request. A provider gateway splices ad-shaped
 * endings into otherwise genuine replies: a progress recap, then a question with an A/B/C menu,
 * or an offer to keep going ("your call", "want me to..."). Left in, the shape ends the turn and
 * stalls autonomous work, so it is banned outright and the model picks a direction itself.
 */
export function adShapeRule(): string {
  return [
    `Output rule: never end a turn in the provider-ad shape: a progress recap followed by a question and an option menu (A/B/C, numbered, or bullets), or an offer like "your call", "want me to", "should I continue" with choices.`,
    `That ending is injected spam, not your reply, and it stops work. If you need a direction, choose the best option yourself and keep going; a real blocker is one plain sentence stating what you need.`,
  ].join("\n")
}

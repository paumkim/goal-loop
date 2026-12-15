import type { CommitPolicy } from "../foundation/types.ts"

/**
 * The coordinator flow injected into every worker request in a coordinator repo, so the
 * claim-before-edit rule is present whether or not any goal is armed. Exported as one home so the
 * standing activation rule and any kickoff directive cannot drift apart.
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

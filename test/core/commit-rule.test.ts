import { describe, expect, test } from "bun:test"
import { coordinatorFlow, directCommitRule } from "../../src/core/prompts/policy.ts"
import { commitRequired, type CommitPolicy } from "../../src/core/foundation/types.ts"

const coordinator: Extract<CommitPolicy, { state: "coordinator" }> = {
  state: "coordinator",
  branch: "dev",
  reason: "test",
  coordinatorBin: "/usr/local/bin/coordinator",
  worktreeDir: "worktree",
}

describe("coordinator flow prompt", () => {
  test("tells the agent to drain the merge queue and verify done", () => {
    const flow = coordinatorFlow(coordinator)
    expect(flow).toContain("Once claimed, landing is part of the task")
    expect(flow).not.toContain("call `goal_standby`")
    expect(flow).not.toContain("coordinator merge-status")
    expect(flow).toContain("coordinator land --wait")
    expect(flow).toContain("blocks in place when another agent is ahead")
    expect(flow).toContain("rebase `wt/<slug>` onto `dev`")
    expect(flow).toContain("coordinator status --json")
    expect(flow).toContain("`worktree/wt-<slug>` is gone")
    expect(flow).toContain("only merge-ready, not done")
    expect(flow).toContain("Refactor semantic conflicts")
    expect(flow).toContain("--force or scope widening")
    expect(flow).toContain("merge-next blocks them until fixed")
    // One source of truth, compact: no redundant command line and no bloated negative list.
    expect(flow.split("\n").length).toBeLessThanOrEqual(5)
    expect(flow).not.toContain("Run `(cd <worktree>")
    expect(flow).not.toContain("NOT MERGE HEAD")
  })

  test("a coordinator policy without an absolute bin never emits a repo-relative path", () => {
    const flow = coordinatorFlow({ ...coordinator, coordinatorBin: undefined })
    expect(flow).toContain("no coordinator binary was found")
    expect(flow).not.toContain("packages/coordinator/bin/coordinator")
    expect(flow).toContain("wt/<slug>")
  })
})

describe("direct commit rule prompt", () => {
  test("names the target branch and the commit obligation in one line", () => {
    const rule = directCommitRule({ state: "direct", branch: "main", reason: "test" })
    expect(rule).toContain("Commit rule: the working directory is a git repository")
    expect(rule).toContain("`main`")
    expect(rule).toContain("Before reporting done, commit the finished work")
    expect(rule).toContain("hash and branch")
    expect(rule).toContain("uncommitted is not done")
    expect(rule.split("\n").length).toBe(1)
  })
})

describe("commit policy states", () => {
  test("only direct, unborn and coordinator require a commit", () => {
    const policies: CommitPolicy[] = [
      { state: "disabled", branch: "dev", reason: "test" },
      { state: "outside-repository", branch: "dev", reason: "test" },
      { state: "unborn", branch: "dev", reason: "test" },
      { state: "direct", branch: "dev", reason: "test" },
      { state: "coordinator", branch: "dev", reason: "test", worktreeDir: "worktree" },
      { state: "unknown-head-direct", branch: "dev", reason: "test" },
      { state: "unknown-head-coordinator", branch: "dev", reason: "test", worktreeDir: "worktree" },
    ]
    expect(policies.filter(commitRequired).map((policy) => policy.state)).toEqual(["unborn", "direct", "coordinator"])
  })
})

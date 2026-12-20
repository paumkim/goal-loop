import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hashWorktreeDiff, runVerification } from "../../src/plugin/goal-loop/verification-runner.ts"

const DIFF_HASH = "sha256:normalized-test-diff"

function sequentialRunIds(): () => string {
  let count = 0
  return () => `run-${++count}`
}

describe("runVerification", () => {
  test("verifies a passing first run with a default UUID run ID", async () => {
    const roots: string[] = []
    const state = await runVerification({
      root: "/repo",
      hashDiff: () => DIFF_HASH,
      runChecks: (root) => {
        roots.push(root)
        return null
      },
    })

    expect(state.status).toBe("verified")
    expect(state.lastVerifiedDiffHash).toBe(DIFF_HASH)
    expect(state.currentRunId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(roots).toEqual(["/repo"])
  })

  test("uses one fresh run and the same diff hash for a retry", async () => {
    const outcomes = [1, 0]
    let calls = 0
    const state = await runVerification({
      root: "/repo",
      hashDiff: () => DIFF_HASH,
      createRunId: sequentialRunIds(),
      runChecks: () => outcomes[calls++] ?? 1,
    })

    expect(state.status).toBe("verified")
    expect(state.currentRunId).toBe("run-2")
    expect(state.currentDiffHash).toBe(DIFF_HASH)
    expect(state.retryCount).toBe(1)
    expect(calls).toBe(2)
  })

  test("escalates the second failure with the final structured report", async () => {
    let calls = 0
    const state = await runVerification({
      root: "/repo",
      hashDiff: () => DIFF_HASH,
      createRunId: sequentialRunIds(),
      runChecks: () => {
        calls += 1
        return calls === 1 ? 1 : 2
      },
    })

    expect(state.status).toBe("escalated")
    expect(calls).toBe(2)
    expect(state.lastReport).toMatchObject({
      reason: "failed_check",
      diffHash: DIFF_HASH,
      runId: "run-2",
      retryCount: 1,
      maxRetries: 1,
    })
  })

  test("treats a thrown check failure as a failed attempt and retries once", async () => {
    let calls = 0
    const state = await runVerification({
      root: "/repo",
      hashDiff: () => DIFF_HASH,
      createRunId: sequentialRunIds(),
      runChecks: () => {
        calls += 1
        if (calls === 1) throw new Error("check runner crashed")
        return 0
      },
    })

    expect(state.status).toBe("verified")
    expect(calls).toBe(2)
  })

  test("does not run checks when diff inspection fails", async () => {
    let calls = 0
    const pending = runVerification({
      root: "/repo",
      hashDiff: () => {
        throw new Error("git inspection failed")
      },
      runChecks: () => {
        calls += 1
        return null
      },
    })

    await expect(pending).rejects.toThrow("git inspection failed")
    expect(calls).toBe(0)
  })

  test("fails closed when checks change the worktree diff", async () => {
    let hashes = 0
    let calls = 0
    const pending = runVerification({
      root: "/repo",
      hashDiff: () => {
        hashes += 1
        return hashes === 1 ? DIFF_HASH : "sha256:changed-during-check"
      },
      runChecks: () => {
        calls += 1
        return null
      },
    })

    await expect(pending).rejects.toThrow("changed during verification")
    expect(calls).toBe(1)
  })

  test("fails closed instead of retrying with a reused run ID", async () => {
    let calls = 0
    const state = await runVerification({
      root: "/repo",
      hashDiff: () => DIFF_HASH,
      createRunId: () => "same-run",
      runChecks: () => {
        calls += 1
        return 1
      },
    })

    expect(state.status).toBe("unverified")
    expect(state.currentRunId).toBe("same-run")
    expect(state.lastReport?.retryCount).toBe(0)
    expect(calls).toBe(1)
  })
})

describe("hashWorktreeDiff", () => {
  test("normalizes whitespace, includes untracked status, and fails closed without git", () => {
    const root = mkdtempSync(join(tmpdir(), "work-verification-runner-"))
    const environment = {
      ...process.env,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    }
    const git = (args: string[]) =>
      execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
        cwd: root,
        env: environment,
        encoding: "utf8",
      })

    try {
      git(["init", "-q", "-b", "dev"])
      writeFileSync(join(root, "tracked.txt"), "alpha = 1;\n")
      git(["add", "tracked.txt"])
      git(["commit", "-q", "-m", "initial"])

      writeFileSync(join(root, "tracked.txt"), "alpha = 1;\n")
      const original = hashWorktreeDiff(root)
      writeFileSync(join(root, "tracked.txt"), "alpha=1;\n")
      expect(hashWorktreeDiff(root)).toBe(original)

      writeFileSync(join(root, "tracked.txt"), "alpha = 2;\n")
      const changed = hashWorktreeDiff(root)
      expect(changed).not.toBe(original)

      writeFileSync(join(root, "untracked.txt"), "new file\n")
      const withUntracked = hashWorktreeDiff(root)
      expect(withUntracked).not.toBe(changed)
      writeFileSync(join(root, "untracked.txt"), "changed file\n")
      expect(hashWorktreeDiff(root)).not.toBe(withUntracked)

      rmSync(join(root, ".git"), { recursive: true, force: true })
      expect(() => hashWorktreeDiff(root)).toThrow(/integration base/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("hashes untracked symlinks as link targets, never outside file contents", () => {
    const root = mkdtempSync(join(tmpdir(), "work-verification-runner-link-"))
    const outside = mkdtempSync(join(tmpdir(), "work-verification-runner-outside-"))
    const environment = {
      ...process.env,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    }
    const git = (args: string[]) =>
      execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
        cwd: root,
        env: environment,
        encoding: "utf8",
      })

    try {
      git(["init", "-q", "-b", "dev"])
      git(["commit", "-q", "--allow-empty", "-m", "initial"])
      const marker = join(outside, "marker.txt")
      const other = join(outside, "other.txt")
      writeFileSync(marker, "outside-A\n")
      writeFileSync(other, "outside-B\n")
      const link = join(root, "untracked-link.txt")
      symlinkSync(marker, link)

      const original = hashWorktreeDiff(root)
      writeFileSync(marker, "changed outside\n")
      expect(hashWorktreeDiff(root)).toBe(original)

      rmSync(link)
      symlinkSync(other, link)
      expect(hashWorktreeDiff(root)).not.toBe(original)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

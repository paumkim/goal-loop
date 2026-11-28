/** `approve --verify` must report a broken verifier, never throw on empty spawn streams. */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { approve } from "../../src/prompter/review.ts"
import { DEFAULT_CONFIG } from "../../src/prompter/defaults.ts"
import type { Config, TaskState } from "../../src/prompter/types.ts"

const git = (cwd: string, ...args: string[]): string => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim()

const setup = (): { repo: string; sha: string; config: Config; stateFile: string; task: TaskState } => {
  const repo = mkdtempSync(path.join(tmpdir(), "prompter-verify-"))
  git(repo, "init", "-q", "-b", "dev")
  git(repo, "config", "user.email", "test@local")
  git(repo, "config", "user.name", "test")
  writeFileSync(path.join(repo, "BACKLOG.md"), "- [ ] t1 do the thing\n")
  writeFileSync(path.join(repo, "f.txt"), "one\n")
  git(repo, "add", "f.txt")
  git(repo, "commit", "-q", "-m", "init")
  const sha = git(repo, "rev-parse", "HEAD")
  return {
    repo,
    sha,
    config: { ...DEFAULT_CONFIG, backlog: "BACKLOG.md", baseBranch: "dev" },
    stateFile: path.join(repo, "state.jsonl"),
    task: {
      id: "t1", objective: "do the thing", status: "in_review", repo,
      branch: "autonomy/t1", worktree: path.join(repo, "worktree", "t1"), commit: sha,
      requestedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    },
  }
}

const deps = { exists: () => false, env: {} }

describe("approve --verify", () => {
  test("a verify command that cannot spawn yields a failed review with a diagnostic", () => {
    const { repo, config, stateFile, task } = setup()
    // Keep git resolvable so the approval guards run, but remove bash from PATH so the verify spawn fails.
    const bin = mkdtempSync(path.join(tmpdir(), "prompter-no-bash-"))
    symlinkSync(spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim(), path.join(bin, "git"))
    const savedPath = process.env.PATH
    try {
      process.env.PATH = bin
      const result = approve(task, { ...config, verifyCommand: "true" }, repo, stateFile, deps, { runVerify: true })
      expect(result.ok).toBe(false)
      expect(result.message).toContain("verification failed")
      expect(result.message).toMatch(/:\n\S/)
    } finally {
      if (savedPath === undefined) delete process.env.PATH
      else process.env.PATH = savedPath
    }
  })

  test("a verify command killed by a signal yields a failed review, not a TypeError", () => {
    const { repo, config, stateFile, task } = setup()
    const result = approve(task, { ...config, verifyCommand: "kill -KILL $$" }, repo, stateFile, deps, { runVerify: true })
    expect(result.ok).toBe(false)
    expect(result.message).toContain("verification failed")
    expect(result.message).toMatch(/:\n\S/)
  })
})

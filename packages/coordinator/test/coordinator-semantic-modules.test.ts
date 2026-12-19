import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const coordinator = join(import.meta.dir, "..", "bin", "coordinator")
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_EDITOR: "true",
}

let fixtureDir = ""

const git = (cwd: string, args: string[], date?: string) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", cwd, ...args], {
    env: date ? { ...gitEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : gitEnv,
    encoding: "utf8",
  })

const run = (cwd: string, args: string[]) =>
  spawnSync("bash", [coordinator, ...args], { cwd, encoding: "utf8", env: gitEnv })

const setup = () => {
  fixtureDir = mkdtempSync(join(tmpdir(), "coordinator-semantic-modules-"))
  git(fixtureDir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(fixtureDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "true" } }) + "\n")
  mkdirSync(join(fixtureDir, ".goal-loop/coordinator"), { recursive: true })
  writeFileSync(
    join(fixtureDir, ".goal-loop/coordinator/config.json"),
    JSON.stringify({ devBranch: "dev", worktreeDir: "worktree" }) + "\n",
  )
  writeFileSync(join(fixtureDir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(fixtureDir, ["add", "-A"])
  git(fixtureDir, ["commit", "-q", "-m", "initial"], "2026-11-01T10:00:00+00:00")
}

afterEach(() => {
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true })
  fixtureDir = ""
})

const lease = (slug: string) =>
  JSON.parse(readFileSync(join(fixtureDir, ".goal-loop/coordinator/state.json"), "utf8")).leases[slug]

const claimCommitSubmit = (slug: string, path: string, content: string, date: string) => {
  expect(run(fixtureDir, ["claim", slug, "--agent", "t", "--paths", path]).status).toBe(0)
  const worktree = join(fixtureDir, "worktree", `wt-${slug}`)
  const target = join(worktree, path)
  mkdirSync(join(target, ".."), { recursive: true })
  writeFileSync(target, content)
  git(worktree, ["add", "-A"])
  git(worktree, ["commit", "-q", "-m", `work for ${slug}`], date)
  expect(run(worktree, ["submit"]).status).toBe(0)
  return worktree
}

describe("coordinator semantic test modules", () => {
  test("different test folders can land sequentially", () => {
    setup()
    const docsWorktree = claimCommitSubmit(
      "docs-test",
      "test/docs/docs-test.test.ts",
      "docs\n",
      "2026-11-02T10:00:00+00:00",
    )
    const runtimeWorktree = claimCommitSubmit(
      "runtime-test",
      "test/runtime/runtime-test.test.ts",
      "runtime\n",
      "2026-11-02T11:00:00+00:00",
    )

    const docsMerge = run(docsWorktree, ["merge-next", "--wait"])
    expect(docsMerge.status, docsMerge.stderr).toBe(0)
    expect(lease("docs-test").status).toBe("done")

    const runtimeMerge = run(runtimeWorktree, ["merge-next", "--wait"])
    expect(runtimeMerge.status, runtimeMerge.stderr).toBe(0)
    expect(lease("runtime-test").status).toBe("done")
    expect(git(fixtureDir, ["show", "dev:test/docs/docs-test.test.ts"])).toBe("docs\n")
    expect(git(fixtureDir, ["show", "dev:test/runtime/runtime-test.test.ts"])).toBe("runtime\n")
  })

  test("different files in the same test folder: the FIFO head lands with a warning, then the peer rebases and lands", () => {
    setup()
    const docsWorktree = claimCommitSubmit(
      "docs-test-a",
      "test/docs/docs-test-a.test.ts",
      "a\n",
      "2026-11-02T10:00:00+00:00",
    )
    const peerWorktree = claimCommitSubmit(
      "docs-test-b",
      "test/docs/docs-test-b.test.ts",
      "b\n",
      "2026-11-02T11:00:00+00:00",
    )
    const devBefore = git(fixtureDir, ["rev-parse", "dev"]).trim()
    // Pin the tie: submittedAt has second granularity, and two submits in the same second
    // used to deadlock because neither key compared as later. The queue order breaks it.
    const statePath = join(fixtureDir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases["docs-test-b"].submittedAt = state.leases["docs-test-a"].submittedAt
    writeFileSync(statePath, JSON.stringify(state) + "\n")

    // Both touch the test/docs module, but a is the FIFO head and b is queued behind it:
    // a lands with a warning instead of deadlocking, and b rebases onto dev afterwards.
    const headMerge = run(docsWorktree, ["merge-next", "--wait"])
    expect(headMerge.status, headMerge.stderr).toBe(0)
    expect(headMerge.stderr).toContain("behind this merge in the FIFO queue")
    expect(headMerge.stderr).toContain("docs-test-b")
    expect(headMerge.stderr).toContain("test/docs")
    expect(headMerge.stderr).not.toContain("SEMANTIC-RISK")
    expect(lease("docs-test-a").status).toBe("done")
    expect(git(fixtureDir, ["rev-parse", "dev"]).trim()).not.toBe(devBefore)

    const peerMerge = run(peerWorktree, ["merge-next", "--wait"])
    expect(peerMerge.status, peerMerge.stderr).toBe(0)
    expect(lease("docs-test-b").status).toBe("done")
    expect(git(fixtureDir, ["show", "dev:test/docs/docs-test-a.test.ts"])).toBe("a\n")
    expect(git(fixtureDir, ["show", "dev:test/docs/docs-test-b.test.ts"])).toBe("b\n")
  })
})

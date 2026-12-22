import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  GIT_EDITOR: "true",
}

const git = (dir: string, args: string[]) =>
  spawnSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" })

const run = (dir: string, args: string[]) => spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: GIT_ENV })

let dir: string

afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Minimal coordinator repo: dev branch, one tracked file, writable state. */
const setup = (leases: Record<string, unknown>, mergeLock: unknown = null) => {
  dir = mkdtempSync(join(tmpdir(), "merge-done-abort-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "tracked.txt"), "base\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), JSON.stringify({ devBranch: "dev", worktreeDir: "worktree" }) + "\n")
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), JSON.stringify({ version: 1, leases, mergeLock }) + "\n")
  git(dir, ["add", "tracked.txt"])
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-qm", "base"])
  return dir
}

const state = () => JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
const branches = (glob: string) => git(dir, ["branch", "--format=%(refname:short)", "--list", glob]).stdout.trim()

const writeHolder = (contents: string) => {
  const holderDir = join(dir, ".goal-loop/coordinator/.merge-lock")
  mkdirSync(holderDir, { recursive: true })
  writeFileSync(join(holderDir, "holder"), contents)
}

const submittedLease = { status: "submitted", branch: "wt/foo", submittedAt: "2026-12-01T10:00:00Z" }

describe("merge-done / merge-abort slug + lock cleanup", () => {
  test("merge-done accepts the qualified wt/<slug> lease name", () => {
    setup({ foo: submittedLease })
    git(dir, ["branch", "wt/foo", "dev"])
    const result = run(dir, ["merge-done", "wt/foo"])
    expect(result.status).toBe(0)
    expect(state().leases.foo.status).toBe("done")
  })

  test("merge-done deletes every ancestor scratch branch, not just the first", () => {
    setup({ foo: submittedLease })
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    git(dir, ["branch", "merge-check-foo-2-bbb", "dev"])
    expect(branches("merge-check-foo-*").split("\n").filter(Boolean)).toHaveLength(2)
    const result = run(dir, ["merge-done", "foo"])
    expect(result.status).toBe(0)
    expect(branches("merge-check-foo-*")).toBe("")
  })

  test("merge-abort accepts the qualified wt/<slug> lease name", () => {
    setup({ foo: submittedLease })
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const result = run(dir, ["merge-abort", "wt/foo"])
    expect(result.status).toBe(0)
    expect(state().leases.foo.status).toBe("submitted")
    expect(branches("merge-check-foo-*")).toBe("")
  })

  test("merge-abort clears a recorded merge lock for the aborted slug with no live holder", () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", pid: 999999, startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    const result = run(dir, ["merge-abort", "foo"])
    expect(result.status).toBe(0)
    expect(state().mergeLock).toBeNull()
  })

  test("merge-abort warns and keeps the recorded lock when clearing it fails", () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", pid: 999999, startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    const shimDir = join(dir, "jq-shim")
    mkdirSync(shimDir, { recursive: true })
    const realJq = spawnSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim()
    writeFileSync(join(shimDir, "jq"), `#!/bin/sh\ncase "$*" in *".mergeLock = null"*) exit 5;; esac\nexec "${realJq}" "$@"\n`)
    chmodSync(join(shimDir, "jq"), 0o755)
    const abortResult = spawnSync(SCRIPT, ["merge-abort", "foo"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, PATH: `${shimDir}:${process.env.PATH ?? ""}` },
    })
    expect(abortResult.status).toBe(1)
    expect(abortResult.stderr).toContain("could not clear the merge lock")
    expect(abortResult.stdout).not.toContain("cleared stale merge lock")
    expect(abortResult.stdout).toContain("lease foo stays submitted")
    expect(state().mergeLock.slug).toBe("foo")
  })

  test("merge-abort does not clear a merge lock owned by another slug", () => {
    setup({ foo: submittedLease }, { slug: "other", pid: 999999, startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    const result = run(dir, ["merge-abort", "foo"])
    expect(result.status).toBe(0)
    expect(state().mergeLock.slug).toBe("other")
  })

  test("merge-abort does not clear a merge lock owned by a live holder", () => {
    setup({ foo: submittedLease }, { slug: "foo", pid: process.pid, startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    const result = run(dir, ["merge-abort", "foo"])
    expect(result.status).toBe(0)
    expect(state().mergeLock.slug).toBe("foo")
  })

  test("merge-abort refuses to discard the scratch branch of a running merge", () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", pid: process.pid, startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const result = run(dir, ["merge-abort", "foo"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("refusing to discard its scratch branch")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock.slug).toBe("foo")
  })

  test("merge-abort clears a stale lock under the state lock, so a concurrent claim survives", async () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", pid: 999999, startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    // The write-path sleep widens the read-modify-write window: without the state lock the
    // concurrent claim would land inside it and be erased by the abort's mv.
    const slow = { ...GIT_ENV, COORDINATOR_TEST_STATE_WRITE_SLEEP: "1" }
    const abort = Bun.spawn([SCRIPT, "merge-abort", "foo"], { cwd: dir, env: slow, stdout: "pipe", stderr: "pipe" })
    await new Promise((resolve) => setTimeout(resolve, 200))
    const claim = Bun.spawn([SCRIPT, "claim", "racing", "--agent", "t", "--paths", "pr/**"], { cwd: dir, env: GIT_ENV, stdout: "pipe", stderr: "pipe" })
    const [abortCode, claimCode] = await Promise.all([abort.exited, claim.exited])
    expect(abortCode).toBe(0)
    expect(claimCode).toBe(0)
    expect(state().mergeLock).toBeNull()
    expect(state().leases.racing?.status).toBe("claimed")
  })

  test("merge-done refuses on an unreadable lease record instead of reporting it missing", () => {
    setup({ foo: "junk" })
    const mergeDoneRun = run(dir, ["merge-done", "foo"])
    expect(mergeDoneRun.status).toBe(1)
    expect(mergeDoneRun.stderr).toContain("could not read lease foo")
    expect(mergeDoneRun.stderr).not.toContain("<missing>")
    expect(state().leases.foo).toBe("junk")
  })

  test("merge-abort refuses to discard scratch branches when the holder pid cannot be read", () => {
    // String-form mergeLock: the slug reads back as the string itself, but
    // `.mergeLock.pid` errors — the holder pid is unknown, not absent.
    setup({ foo: submittedLease }, "foo")
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
  })

  test("merge-abort refuses to discard scratch branches when the holder record is unreadable", () => {
    // State proves the slug but carries no pid; the holder file itself cannot be
    // read (a directory where the record belongs), so the pid is unknown, not absent.
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    mkdirSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"), { recursive: true })
    const holderAbortRun = run(dir, ["merge-abort", "foo"])
    expect(holderAbortRun.status).toBe(1)
    expect(holderAbortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
  })

  test("merge-abort refuses a malformed state holder pid", () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", pid: "not-a-pid", startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock.pid).toBe("not-a-pid")
  })

  test("merge-abort refuses a state holder record without a pid", () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock.slug).toBe("foo")
  })

  test("merge-abort refuses a present holder record without a pid", () => {
    setup({ foo: submittedLease }, null)
    writeHolder("slug=foo branch=wt/foo started=2026-12-01T10:00:00Z\n")
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock).toBeNull()
  })

  test("merge-abort refuses a live holder record when the state mirror has no lock", () => {
    setup({ foo: submittedLease }, null)
    writeHolder(`slug=foo branch=wt/foo pid=${process.pid} started=2026-12-01T10:00:00Z\n`)
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("refusing to discard its scratch branch")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock).toBeNull()
  })

  test("merge-abort still discards scratch branches for a dead holder-only record", () => {
    setup({ foo: submittedLease }, null)
    writeHolder("slug=foo branch=wt/foo pid=999999 started=2026-12-01T10:00:00Z\n")
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(0)
    expect(branches("merge-check-foo-*")).toBe("")
    expect(state().mergeLock).toBeNull()
  })

  test("merge-abort refuses conflicting state and holder slugs", () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", startedAt: "2026-12-01T10:00:00Z" })
    writeHolder("slug=other branch=wt/other pid=999999 started=2026-12-01T10:00:00Z\n")
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock.slug).toBe("foo")
  })

  test("merge-abort refuses mismatched pids for the same slug", () => {
    setup({ foo: submittedLease }, { slug: "foo", branch: "wt/foo", scratch: "merge-check-foo-1-aaa", pid: process.pid, startedAt: "2026-12-01T10:00:00Z" })
    writeHolder("slug=foo branch=wt/foo pid=999999 started=2026-12-01T10:00:00Z\n")
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock.pid).toBe(process.pid)
  })

  test("merge-abort falls back to a live legacy record when the holder file is empty", () => {
    setup({ foo: submittedLease }, null)
    writeHolder("")
    writeFileSync(join(dir, ".goal-loop/coordinator/.merge-lock-file"), `slug=foo branch=wt/foo pid=${process.pid} started=2026-12-01T10:00:00Z\n`)
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("refusing to discard its scratch branch")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
    expect(state().mergeLock).toBeNull()
  })

  test("merge-abort refuses a state lock with a live pid but no slug", () => {
    setup({ foo: submittedLease }, { pid: process.pid, startedAt: "2026-12-01T10:00:00Z" })
    writeHolder("slug=other branch=wt/other pid=999999 started=2026-12-01T10:00:00Z\n")
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
  })

  test("merge-abort refuses an invalid state lock slug", () => {
    setup({ foo: submittedLease }, { slug: "FOO", pid: process.pid, startedAt: "2026-12-01T10:00:00Z" })
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
  })

  test("merge-abort refuses an invalid holder record slug", () => {
    setup({ foo: submittedLease }, null)
    writeHolder(`slug=FOO branch=wt/FOO pid=${process.pid} started=2026-12-01T10:00:00Z\n`)
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const abortRun = run(dir, ["merge-abort", "foo"])
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("could not read the merge holder pid")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
  })

  test("merge-abort refuses when the merge lock cannot be acquired", () => {
    setup({ foo: submittedLease }, null)
    git(dir, ["branch", "wt/foo", "dev"])
    git(dir, ["branch", "merge-check-foo-1-aaa", "dev"])
    const shimDir = join(dir, "flock-shim")
    mkdirSync(shimDir, { recursive: true })
    writeFileSync(join(shimDir, "flock"), "#!/bin/sh\nexit 1\n")
    chmodSync(join(shimDir, "flock"), 0o755)
    const abortRun = spawnSync(SCRIPT, ["merge-abort", "foo"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, PATH: `${shimDir}:${process.env.PATH ?? ""}` },
    })
    expect(abortRun.status).toBe(1)
    expect(abortRun.stderr).toContain("a merge holds the merge lock")
    expect(branches("merge-check-foo-*")).toContain("merge-check-foo-1-aaa")
  })
})

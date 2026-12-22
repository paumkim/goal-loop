import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, lstatSync, symlinkSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { COORDINATOR_CONTROL_ENV_VARS, scrubCoordinatorControlEnv } from "../preload-env-scrub.ts"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  GIT_EDITOR: "true",
}

const git = (dir: string, args: string[], date?: string) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], {
    env: date ? { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : GIT_ENV,
    encoding: "utf8",
  })

const gitAllowFail = (dir: string, args: string[]) =>
  spawnSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" })

const run = (dir: string, args: string[], extraEnv?: Record<string, string>) =>
  spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: { ...GIT_ENV, ...(extraEnv ?? {}) } })

let dir: string

const setup = (checkScript: string, extraConfig: Record<string, string> = {}) => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-safety-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: checkScript } }) + "\n")
  writeFileSync(join(dir, "tracked.txt"), "base\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(
    join(dir, ".goal-loop/coordinator/config.json"),
    JSON.stringify({ devBranch: "dev", worktreeDir: "worktree", ...extraConfig }) + "\n",
  )
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"], "2026-11-01T10:00:00+00:00")
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** A `git` shim on PATH that fails only invocations matching `pattern` (exit 128), else delegates. */
const failingGitShim = (pattern: string): Record<string, string> => {
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()
  const shimDir = join(dir, "git-shim")
  mkdirSync(shimDir, { recursive: true })
  writeFileSync(join(shimDir, "git"), `#!/bin/sh\ncase "$*" in *"${pattern}"*) exit 128;; esac\nexec "${realGit}" "$@"\n`)
  chmodSync(join(shimDir, "git"), 0o755)
  return { PATH: `${shimDir}:${process.env.PATH ?? ""}` }
}

/** Loop a worktree's git index: rev-parse still succeeds, but git status fails (ELOOP). */
const loopGitIndex = (wt: string) => {
  const gitDir = execFileSync("git", ["-C", wt, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim()
  const index = join(gitDir, "index")
  rmSync(index)
  symlinkSync(index, index)
}

/**
 * Replace a worktree path with a regular file: present, but not a directory.
 * (A symlink component is refused earlier by contained_worktree_rel; a regular
 * file passes containment and reaches the `[ -d ]` decision gates.)
 */
const fileWorktreePath = (wt: string) => {
  rmSync(wt, { recursive: true, force: true })
  writeFileSync(wt, "not a directory\n")
}

/** Claim, write files in the wt worktree, commit, submit. Returns the worktree path. */
const claimCommitSubmit = (slug: string, files: Record<string, string>, date: string, paths = ".") => {
  expect(run(dir, ["claim", slug, "--agent", "t", "--paths", paths]).status).toBe(0)
  const wt = join(dir, "worktree", `wt-${slug}`)
  for (const [rel, content] of Object.entries(files)) {
    const target = join(wt, rel)
    mkdirSync(join(target, ".."), { recursive: true })
    writeFileSync(target, content)
  }
  git(wt, ["add", "-A"])
  git(wt, ["commit", "-q", "-m", `work for ${slug}`], date)
  expect(run(wt, ["submit"]).status).toBe(0)
  return wt
}

const lease = (slug: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).leases[slug]

const savedRefs = () =>
  git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim().split("\n").filter(Boolean)

describe("never destroy uncommitted work (requirement 1)", () => {
  test("merge-next stashes uncommitted bytes into a named ref and prints recovery", () => {
    setup("true")
    const wt = claimCommitSubmit("preserve", { committed: "in\n" }, "2026-11-02T10:00:00+00:00")
    // uncommitted: one untracked file and one modification to a tracked file
    writeFileSync(join(wt, "untracked.txt"), "precious\n")
    writeFileSync(join(wt, "tracked.txt"), "modified\n")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    // the worktree is gone, but the bytes are recoverable from the named ref
    expect(savedRefs().length).toBe(1)
    const ref = savedRefs()[0]!
    // untracked file content lives in the third parent of the stash commit
    expect(git(dir, ["show", `${ref}^3:untracked.txt`])).toBe("precious\n")
    // tracked modification is stashed as the diff between the stash base and index commit
    expect(git(dir, ["diff", `${ref}^1`, `${ref}`, "--", "tracked.txt"])).toContain("+modified")
    // and a real stash apply of the named ref restores both
    git(dir, ["stash", "apply", ref])
    expect(readFileSync(join(dir, "untracked.txt"), "utf8")).toBe("precious\n")
    expect(readFileSync(join(dir, "tracked.txt"), "utf8")).toBe("modified\n")
    // stdin restore: leave main clean for the afterEach cleanup
    git(dir, ["reset", "--hard", "HEAD"])
    rmSync(join(dir, "untracked.txt"), { force: true })
    // recovery instructions were printed
    expect(result.stderr + result.stdout).toMatch(/refs\/coordinator\/saved\/preserve-/)
  })

  test("a failed gate never touches the submitted worktree's uncommitted bytes", () => {
    setup("false")
    const wt = claimCommitSubmit("failed-gate", { other: "x\n" }, "2026-11-02T10:00:00+00:00")
    writeFileSync(join(wt, "still-here.txt"), "bytes\n")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(readFileSync(join(wt, "still-here.txt"), "utf8")).toBe("bytes\n")
  })

  test("merge-next leaves the worktree in place when its uncommitted work cannot be inspected", () => {
    setup("true")
    const wt = claimCommitSubmit("status-blind", { "committed.txt": "in\n" }, "2026-11-02T10:00:00+00:00")
    writeFileSync(join(wt, "loose.txt"), "precious\n")
    loopGitIndex(wt)
    const result = run(wt, ["merge-next"])
    expect(result.stderr).toContain("could not inspect")
    // Committed work still lands, but removal without a status check would destroy
    // loose.txt with no saved ref — the worktree is left untouched instead.
    expect(result.status).toBe(0)
    expect(readFileSync(join(dir, "committed.txt"), "utf8")).toBe("in\n")
    expect(readFileSync(join(wt, "loose.txt"), "utf8")).toBe("precious\n")
  })

  test("merge-next refuses drift inspection when the lease worktree path is present but not a directory", () => {
    setup("true")
    const wt = claimCommitSubmit("dashd-blind", { "committed.txt": "in\n" }, "2026-11-02T10:00:00+00:00")
    fileWorktreePath(wt)
    const result = run(dir, ["merge-next", "dashd-blind"])
    // A looped worktree path is present-but-unreadable, not absent: skipping the
    // drift guard silently would merge without verifying HEAD against the branch.
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("present but not a directory")
    expect(existsSync(join(dir, "committed.txt"))).toBe(false)
    expect(lease("dashd-blind").status).toBe("submitted")
  })

  test("gitignored files in the lease worktree are preserved before a forced removal", () => {
    setup("true")
    const wt = claimCommitSubmit(
      "preserve-ignored",
      {
        ".gitignore": "ignored.env\nnode_modules/\n",
        "ignored.env": "secret bytes\n",
        "node_modules/dep/index.js": "dependency\n",
        "committed.txt": "in\n",
      },
      "2026-11-02T10:00:00+00:00",
    )
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    // The ignored file is uncommitted in the worktree; plain status cannot see it, so the
    // old removal path force-deleted it with nothing saved.
    expect(savedRefs().length).toBe(1)
    const ref = savedRefs()[0]!
    expect(git(dir, ["show", `${ref}^3:ignored.env`])).toBe("secret bytes\n")
    // node_modules is a reproducible dependency tree, not user work: it is deliberately
    // excluded so a real install is never copied into the stash on every removal.
    expect(gitAllowFail(dir, ["show", `${ref}^3:node_modules/dep/index.js`]).status).not.toBe(0)
    // The saved ref restores the ignored bytes like any other stash.
    git(dir, ["stash", "apply", ref])
    expect(readFileSync(join(dir, "ignored.env"), "utf8")).toBe("secret bytes\n")
    git(dir, ["reset", "--hard", "HEAD"])
    rmSync(join(dir, "ignored.env"), { force: true })
    rmSync(join(dir, "node_modules"), { recursive: true, force: true })
  })

  test("generated artifacts are not preserved as saved work: coverage output and docs-watch state", () => {
    setup("true")
    const wt = claimCommitSubmit(
      "preserve-generated",
      {
        ".gitignore": "coverage/\n.docs-watch-state.json\n.docs-watch.log\n",
        "coverage/lcov.info": "SF:src/a.ts\n",
        ".docs-watch-state.json": "{}\n",
        ".docs-watch.log": "changed\n",
        "committed.txt": "in\n",
      },
      "2026-11-02T10:00:00+00:00",
    )
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    // Re-derivable output is rebuilt, not saved: it must not bury real preserved work
    // under a saved ref that holds nothing else.
    expect(savedRefs()).toEqual([])
    expect(readdirSync(join(dir, "worktree")).filter((entry) => entry === "wt-preserve-generated")).toEqual([])
  })

  test("state.json-only dirt is the sanctioned exemption and does not block worktree removal", () => {
    setup("true")
    const wtLease = claimCommitSubmit("exempt", { committed: "y\n" }, "2026-11-02T10:00:00+00:00")
    // dirty the worktree's state.json copy (claim/submit do this by design)
    writeFileSync(join(wtLease, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{"exempt":{"agent":"t"}},"mergeLock":null}\n')
    const result = run(wtLease, ["merge-next"])
    expect(result.status).toBe(0)
    expect(savedRefs()).toEqual([])
    expect(readdirSync(join(dir, "worktree")).filter((f) => f === "wt-exempt")).toEqual([])
  })

  test("merge-next refuses malformed state before touching dev", () => {
    setup("true")
    claimCommitSubmit("malformed-state", { "committed.txt": "in\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), "{ not json")
    const result = run(dir, ["merge-next", "malformed-state"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("malformed")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(existsSync(join(dir, "committed.txt"))).toBe(false)
  })
})

describe("two-phase merge, no silent force (requirement 2)", () => {
  test("--review stops before the fast-forward; merge-done finishes it; merge-abort discards it", () => {
    setup("true")
    const wtReviewed = claimCommitSubmit("reviewed", { "review.txt": "green\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const review = run(wtReviewed, ["merge-next", "--review"])
    expect(review.status).toBe(0)
    expect(review.stdout).toContain("finish:")
    expect(review.stdout).toContain("merge-done reviewed")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    const scratch = git(dir, ["branch", "--format=%(refname:short)", "--list", "merge-check-reviewed-*"]).trim()
    expect(scratch).toMatch(/^merge-check-reviewed-/)
    // lease stays submitted until the human finishes
    expect(lease("reviewed").status).toBe("submitted")
    // the human fast-forwards dev by hand, then merge-done records the lease
    git(dir, ["merge", "--ff-only", scratch])
    const done = run(dir, ["merge-done", "reviewed"])
    expect(done.status).toBe(0)
    expect(lease("reviewed").status).toBe("done")
    expect(git(dir, ["rev-parse", "dev"]).trim()).not.toBe(devBefore)

    // abort path on a fresh lease
    const wtDiscarded = claimCommitSubmit("discarded", { "discard.txt": "x\n" }, "2026-11-03T10:00:00+00:00")
    const review2 = run(wtDiscarded, ["merge-next", "--review"])
    expect(review2.status).toBe(0)
    expect(review2.stdout).toContain("merge-abort discarded")
    const abort = run(dir, ["merge-abort", "discarded"])
    expect(abort.status).toBe(0)
    expect(lease("discarded").status).toBe("submitted")
    expect(git(dir, ["branch", "--list", "merge-check-discarded-*"]).trim()).toBe("")
  })

  test("any failure leaves dev untouched and prints the exact recovery command", () => {
    setup("test -f FIXED")
    const wtRedGate = claimCommitSubmit("red-gate", { OTHER: "x\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wtRedGate, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("recovery:")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("red-gate").status).toBe("submitted")
  })
})

describe("lease-scoped paths, enforced at submit (requirement 3)", () => {
  test("submit fails when a commit touches files outside the claimed paths", () => {
    setup("true")
    const claim = run(dir, ["claim", "scoped", "--agent", "t", "--paths", "src/only.ts"])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-scoped")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "only.ts"), "claimed\n")
    writeFileSync(join(wt, "escaped.ts"), "not claimed\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "oops"], "2026-11-02T10:00:00+00:00")
    const submit = run(wt, ["submit"])
    expect(submit.status).toBe(1)
    expect(submit.stderr).toContain("escaped.ts")
    expect(submit.stderr).toContain("submit --force")
    expect(lease("scoped").status).toBe("claimed")
  })

  test("submit --force overrides and logs the override to the lease record", () => {
    setup("true")
    const claim = run(dir, ["claim", "forced", "--agent", "t", "--paths", "src/only.ts"])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-forced")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "only.ts"), "claimed\n")
    writeFileSync(join(wt, "escaped.ts"), "not claimed\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "oops"], "2026-11-02T10:00:00+00:00")
    const submit = run(wt, ["submit", "--force"])
    expect(submit.status).toBe(0)
    expect(lease("forced").status).toBe("submitted")
    expect(lease("forced").forcedScope).toBe(true)
    expect(lease("forced").forcedScopeFiles).toContain("escaped.ts")
  })

  test("configured shared scopes are allowed for everyone", () => {
    setup("true", { sharedPaths: "SPEC.md,docs/shared/" })
    const claim = run(dir, ["claim", "shared-user", "--agent", "t", "--paths", "src/only.ts"])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-shared-user")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "only.ts"), "claimed\n")
    writeFileSync(join(wt, "SPEC.md"), "marker\n")
    mkdirSync(join(wt, "docs", "shared"), { recursive: true })
    writeFileSync(join(wt, "docs", "shared", "pool.md"), "shared\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "shared work"], "2026-11-02T10:00:00+00:00")
    const submit = run(wt, ["submit"])
    expect(submit.status).toBe(0)
  })

  test("the default shared scopes include docs/changelog.html (no claim needed, no race)", () => {
    setup("true")
    const claim = run(dir, ["claim", "changelog-touch", "--agent", "t", "--paths", "src/only.ts"])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-changelog-touch")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "only.ts"), "claimed\n")
    mkdirSync(join(wt, "docs"), { recursive: true })
    writeFileSync(join(wt, "docs", "changelog.html"), "<p>new row</p>\n")
    mkdirSync(join(wt, ".goal-loop", "changelog-pending"), { recursive: true })
    writeFileSync(join(wt, ".goal-loop", "changelog-pending", "changelog-touch.md"), "<!-- behavior-change: shared pending -->\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "changelog row"], "2026-11-02T10:00:00+00:00")
    const submit = run(wt, ["submit"])
    expect(submit.status).toBe(0)
  })

  test("a glob scope matches its subtree and exact files", () => {
    setup("true")
    const claim = run(dir, ["claim", "globbed", "--agent", "t", "--paths", "src/**"])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-globbed")
    mkdirSync(join(wt, "src", "deep", "deeper"), { recursive: true })
    writeFileSync(join(wt, "src", "deep", "deeper", "file.ts"), "deep\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "deep"], "2026-11-02T10:00:00+00:00")
    const submit = run(wt, ["submit"])
    expect(submit.status).toBe(0)
  })

  test("a mid-filename glob scope covers matching files and refuses non-matches without --force", () => {
    setup("true")
    const claim = run(dir, ["claim", "mid-glob", "--agent", "t", "--paths", "test/coordinator-*.test.ts"])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-mid-glob")
    mkdirSync(join(wt, "test"), { recursive: true })
    writeFileSync(join(wt, "test", "coordinator-merge-safety.test.ts"), "covered\n")
    writeFileSync(join(wt, "test", "unrelated.test.ts"), "escaped\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "tests"], "2026-11-02T10:00:00+00:00")
    const submit = run(wt, ["submit"])
    expect(submit.status).toBe(1)
    expect(submit.stderr).toContain("unrelated.test.ts")
    expect(submit.stderr).not.toContain("coordinator-merge-safety.test.ts")

    // Only the matching file escapes the claim; the forced override still lands the lease.
    expect(run(wt, ["submit", "--force"]).status).toBe(0)
    expect(lease("mid-glob").forcedScopeFiles).toEqual(["test/unrelated.test.ts"])
  })

  test("submit refuses uncommitted files with guidance to commit first", () => {
    setup("true")
    const claim = run(dir, ["claim", "dirty-guard", "--agent", "t", "--paths", "."])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-dirty-guard")
    writeFileSync(join(wt, "committed.txt"), "in\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "c"], "2026-11-02T10:00:00+00:00")
    writeFileSync(join(wt, "loose.txt"), "loose\n")
    const submit = run(wt, ["submit"])
    expect(submit.status).toBe(1)
    expect(submit.stderr).toContain("uncommitted file(s); they will NOT be merged")
    expect(submit.stderr).toContain("commit them before submit")
    expect(submit.stderr).toContain("submit --force")
    expect(lease("dirty-guard").status).toBe("claimed")
  })

  test("submit refuses when git status fails instead of reading the worktree as clean", () => {
    setup("true")
    const claim = run(dir, ["claim", "blind-submit", "--agent", "t", "--paths", "."])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-blind-submit")
    writeFileSync(join(wt, "committed.txt"), "in\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "c"], "2026-11-02T10:00:00+00:00")
    loopGitIndex(wt)
    const submit = run(wt, ["submit"])
    expect(submit.status).toBe(1)
    expect(submit.stderr).toContain("could not inspect uncommitted work")
    expect(lease("blind-submit").status).toBe("claimed")

    const forced = run(wt, ["submit", "--force"])
    expect(forced.status).toBe(0)
    expect(forced.stderr).toContain("could not inspect uncommitted work")
    expect(lease("blind-submit").status).toBe("submitted")
  })

  test("submit refuses when the scope diff fails instead of reading every commit as in-scope", () => {
    setup("true")
    const claim = run(dir, ["claim", "blind-scope", "--agent", "t", "--paths", "."])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-blind-scope")
    writeFileSync(join(wt, "committed.txt"), "in\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "c"], "2026-11-02T10:00:00+00:00")
    const shimEnv = failingGitShim("diff --name-only")
    const submit = run(wt, ["submit"], shimEnv)
    expect(submit.status).toBe(1)
    expect(submit.stderr).toContain("could not inspect committed files")
    expect(lease("blind-scope").status).toBe("claimed")

    const forced = run(wt, ["submit", "--force"], shimEnv)
    expect(forced.status).toBe(0)
    expect(forced.stderr).toContain("could not inspect committed files")
    expect(lease("blind-scope").status).toBe("submitted")
  })

  test("submit --force leaves uncommitted files behind and lands only committed work", () => {
    setup("true")
    const claim = run(dir, ["claim", "dirty-forced", "--agent", "t", "--paths", "."])
    expect(claim.status).toBe(0)
    const wt = join(dir, "worktree", "wt-dirty-forced")
    writeFileSync(join(wt, "committed.txt"), "in\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "c"], "2026-11-02T10:00:00+00:00")
    writeFileSync(join(wt, "loose.txt"), "precious\n")
    const submit = run(wt, ["submit", "--force"])
    expect(submit.status).toBe(0)
    expect(submit.stderr).toContain("submit --force")
    expect(submit.stderr).toContain("refs/coordinator/saved/")
    expect(lease("dirty-forced").status).toBe("submitted")

    // Only the committed file travels; the loose bytes are preserved, not merged.
    expect(run(wt, ["merge-next"]).status).toBe(0)
    expect(readFileSync(join(dir, "committed.txt"), "utf8")).toBe("in\n")
    expect(existsSync(join(dir, "loose.txt"))).toBe(false)
    expect(savedRefs().some((ref) => ref.includes("dirty-forced"))).toBe(true)
  })

  test("done leases do not block a fresh claim's path overlap check", () => {
    setup("true")
    const wtDone = claimCommitSubmit("done-already", { "shared.ts": "a\n" }, "2026-11-02T10:00:00+00:00")
    expect(run(wtDone, ["merge-next"]).status).toBe(0)
    expect(lease("done-already").status).toBe("done")
    const claim = run(dir, ["claim", "next-up", "--agent", "t", "--paths", "shared.ts"])
    expect(claim.status).toBe(0)
  })
})

describe("gate-computed spec counts (requirement 4)", () => {
  const specFixture = (reality: { files: number; tests: number }) => {
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(
      join(dir, "script", "gate", "spec-check.ts"),
      `#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { join } from "node:path";
const ROOT = join(import.meta.dir, "..", "..");
const reality = JSON.parse(readFileSync(join(ROOT, ".reality.json"), "utf8"));
if (reality.tests < 0) { console.error("bun test exits non-zero (a test failed)"); process.exit(1); }
process.stdout.write("spec-check: ok (" + reality.files + " files, " + reality.tests + " tests — computed at gate time)" + String.fromCharCode(10));
process.exit(0);
`,
    )
    writeFileSync(join(dir, "SPEC.md"), "# fixture\n\nno stored marker\n")
    writeFileSync(join(dir, ".reality.json"), JSON.stringify(reality) + "\n")
  }

  test("merge-next computes counts on the merged tree; SPEC.md is never rewritten", () => {
    setup("bun script/gate/spec-check.ts")
    specFixture({ files: 2, tests: 3 })
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "count-at-gate fixture"])
    const wt = claimCommitSubmit("count-flow", { "src/new.ts": "export {}\n" }, "2026-11-02T10:00:00+00:00", "src/**,SPEC.md,script/**,.reality.json")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("counts computed at gate time")
    expect(git(dir, ["show", "dev:SPEC.md"])).toContain("no stored marker")
    expect(lease("count-flow").status).toBe("done")
  })

  test("a red suite in the merged tree aborts the merge; dev untouched; lease stays submitted", () => {
    setup("bun script/gate/spec-check.ts")
    specFixture({ files: 2, tests: -1 })
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "red suite"])
    const wtRed = claimCommitSubmit("count-red", { "src/new.ts": "export {}\n" }, "2026-11-02T10:00:00+00:00", "src/**,SPEC.md,script/**,.reality.json")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wtRed, ["merge-next"])
    expect(result.status).toBe(1)
    // The fixture's check script IS spec-check, so the merged-tree gate reports it.
    expect(result.stderr).toContain("merged result fails the check")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("count-red").status).toBe("submitted")
  })

  test("when bun run check already includes check:spec, the standalone preflight does not run the suite twice", () => {
    setup("true")
    // Counter lives outside the fixture repo so gate appends cannot dirty the main checkout.
    const counter = join(tmpdir(), `coordinator-spec-count-${process.pid}.txt`)
    rmSync(counter, { force: true })
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(
      join(dir, "script", "gate", "spec-check.ts"),
      `#!/usr/bin/env bun\nimport { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(counter)}, "x\\n");\nprocess.stdout.write("spec-check: counts computed at gate time");\n`,
    )
    // Mirror the real repo: scripts.check chains into check:spec, whose script is spec-check.ts.
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "fixture", scripts: { check: "bun run check:spec", "check:spec": "bun script/gate/spec-check.ts" } }) + "\n",
    )
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "spec dedupe fixture"])
    const wt = claimCommitSubmit("spec-dedupe", { "src/new.ts": "export {}\n" }, "2026-11-02T10:00:00+00:00", "src/**,package.json,script/**")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("covered by the merged-tree gate")
    // Exactly one spec-check run, from the merged-tree gate's check:spec step.
    const runs = existsSync(counter) ? readFileSync(counter, "utf8").split("\n").filter(Boolean).length : 0
    expect(runs).toBe(1)
    expect(lease("spec-dedupe").status).toBe("done")
    rmSync(counter, { force: true })
  })
})

describe("merge-owned changelog (parallel docs cannot race)", () => {
  test("merge-next regenerates the changelog on the merged tree and commits it on the scratch branch", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(
      join(dir, "script", "gate", "docs-watch.ts"),
      `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const ROOT = join(import.meta.dir, "..", "..");
const f = join(ROOT, "docs", "changelog.html");
const c = readFileSync(f, "utf8");
writeFileSync(f, c.replace("<!-- changes:end -->", "<tr><td>merged-row</td></tr><!-- changes:end -->"));
`,
    )
    mkdirSync(join(dir, "docs"), { recursive: true })
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- changes:start -->\n<!-- changes:end -->\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "docs fixture"])
    const wtChangelog = claimCommitSubmit("changelog-flow", { "docs/note.md": "x\n" }, "2026-11-02T10:00:00+00:00", "docs/**")
    const result = run(wtChangelog, ["merge-next"])
    expect(result.status).toBe(0)
    expect(git(dir, ["show", "dev:docs/changelog.html"])).toContain("merged-row")
    expect(lease("changelog-flow").status).toBe("done")
  })

  test("docs-watch failures abort the merge; dev untouched", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(join(dir, "script", "gate", "docs-watch.ts"), "process.exit(1)\n")
    mkdirSync(join(dir, "docs"), { recursive: true })
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- changes:start -->\n<!-- changes:end -->\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "docs fixture broken"])
    const wtChangelogRed = claimCommitSubmit("changelog-red", { "docs/note.md": "x\n" }, "2026-11-02T10:00:00+00:00", "docs/**")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wtChangelogRed, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("docs-watch once failed")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("changelog-red").status).toBe("submitted")
  })
})


describe("merge folds per-slug changelog pending files", () => {
  test("a lease's pending note lands in docs/changelog.html and the pending file is deleted", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    // A no-op docs-watch keeps the folded note intact (the real one only manages stamps/table).
    writeFileSync(join(dir, "script", "gate", "docs-watch.ts"), "process.exit(0)\n")
    mkdirSync(join(dir, "docs"), { recursive: true })
    writeFileSync(join(dir, "docs", "changelog.html"), "<!-- changes:start -->\n<!-- changes:end -->\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "docs fixture"])
    const wt = claimCommitSubmit(
      "pending-fold",
      { ".goal-loop/changelog-pending/pending-fold.md": "<!-- behavior-change: pending fold landed -->\n", "src/note.ts": "export {}\n" },
      "2026-11-02T10:00:00+00:00",
      "src/**,.goal-loop/changelog-pending/**",
    )
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("folded changelog pending for pending-fold")
    expect(git(dir, ["show", "dev:docs/changelog.html"])).toContain("pending fold landed")
    expect(git(dir, ["ls-tree", "-r", "--name-only", "dev", "--", ".goal-loop/changelog-pending/"]).trim()).toBe("")
    expect(lease("pending-fold").status).toBe("done")
  })
})

describe("merge locking that survives crashes (requirement 6)", () => {
  test("stale lock reclamation prints the reclaimed holder instead of silently deleting it", () => {
    setup("true")
    mkdirSync(join(dir, ".goal-loop", "coordinator", ".merge-lock"), { recursive: true })
    writeFileSync(join(dir, ".goal-loop", "coordinator", ".merge-lock-file"), "slug=stuck-merge branch=wt/stuck-merge pid=999999 started=2026-11-01T00:00:00Z\n")
    // backdate the lock dir beyond the 60-minute stale window
    execFileSync("touch", ["-d", "3 hours ago", join(dir, ".goal-loop", "coordinator", ".merge-lock")])
    const wtStaleLock = claimCommitSubmit("stale-lock-work", { f: "x\n" }, "2026-11-02T10:00:00+00:00", "f")
    const result = run(wtStaleLock, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stderr).toContain("reclaiming stale merge lock")
    expect(result.stderr).toContain("stuck-merge")
    expect(result.stdout).toContain("merged into dev")
  })

  test("a live lock held by another merge is reported with its holder", () => {
    setup("true")
    mkdirSync(join(dir, ".goal-loop", "coordinator", ".merge-lock"), { recursive: true })
    writeFileSync(join(dir, ".goal-loop", "coordinator", ".merge-lock-file"), "slug=other-merge branch=wt/other-merge pid=123 started=2026-11-16T10:00:00Z\n")
    const result = run(dir, ["claim", "lock-check", "--agent", "t", "--paths", "lock-a"])
    expect(result.status).toBe(0)
    const wtLockCheck = claimCommitSubmit("lock-check-next", { f: "x\n" }, "2026-11-02T10:00:00+00:00", "f")
    const merge = run(wtLockCheck, ["merge-next"])
    expect(merge.status).toBe(1)
    expect(merge.stderr).toContain("merge lock held")
    expect(merge.stderr).toContain("other-merge")
  })
})

describe("visibility: status, queue, doctor (requirement 7)", () => {
  test("status --json includes per-lease worktree path, uncommitted count and merge flag", () => {
    setup("true")
    claimCommitSubmit("visible", { v: "y\n" }, "2026-11-02T10:00:00+00:00")
    const wt = join(dir, "worktree", "wt-visible")
    writeFileSync(join(wt, "loose.txt"), "loose\n")
    const result = run(dir, ["status", "--json"])
    expect(result.status).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.leases["visible"].worktreePath).toBe(wt)
    expect(parsed.leases["visible"].uncommitted).toBe(1)
    expect(parsed.leases["visible"].mergeInProgress).toBe(false)
  })

  test("status --json defaults to active leases + counts summary; --all includes done leases", () => {
    setup("true")
    claimCommitSubmit("historic", { h: "1\n" }, "2026-11-02T09:00:00+00:00", "h")
    expect(run(join(dir, "worktree", "wt-historic"), ["merge-next"]).status).toBe(0)
    expect(lease("historic").status).toBe("done")

    const wt = claimCommitSubmit("active-lease", { a: "2\n" }, "2026-11-02T10:00:00+00:00", "a")
    writeFileSync(join(wt, "loose.txt"), "loose\n")

    const json = run(dir, ["status", "--json"])
    expect(json.status).toBe(0)
    const parsed = JSON.parse(json.stdout)
    expect(parsed.summary).toEqual({ submitted: 1, done: 1, active: 1, total: 2 })
    expect(Object.keys(parsed.leases)).toEqual(["active-lease"])
    expect(parsed.leases["active-lease"].worktreePath).toBe(wt)
    expect(parsed.leases["active-lease"].uncommitted).toBe(1)
    expect(parsed.leases["active-lease"].mergeInProgress).toBe(false)
    expect(json.stdout).not.toContain("historic")

    const all = run(dir, ["status", "--json", "--all"])
    expect(all.status).toBe(0)
    const full = JSON.parse(all.stdout)
    expect(Object.keys(full.leases).sort()).toEqual(["active-lease", "historic"])
    expect(full.summary).toEqual(parsed.summary)
    expect(full.leases["historic"].status).toBe("done")
  })

  test("status --json rejects unknown flags", () => {
    setup("true")
    const bad = run(dir, ["status", "--json", "--bogus"])
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain("unknown status option: --bogus")
  })

  test("queue is FIFO with position and ETA", () => {
    setup("true")
    claimCommitSubmit("queue-a", { a: "1\n" }, "2026-11-02T10:00:00+00:00", "a")
    claimCommitSubmit("queue-b", { b: "2\n" }, "2026-11-02T11:00:00+00:00", "b")
    const result = run(dir, ["queue", "--json"])
    expect(result.status).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.queue.map((e: { slug: string }) => e.slug)).toEqual(["queue-a", "queue-b"])
    expect(parsed.queue[0].position).toBe(1)
    expect(parsed.queue[1].position).toBe(2)
    expect(parsed.queue[1].etaSeconds).toBeGreaterThan(parsed.queue[0].etaSeconds)
    // human output names the FIFO order too
    const human = run(dir, ["queue"])
    expect(human.stdout).toContain("merge queue")
  })

  test("doctor passes on a healthy repo and fails on a dirty main checkout", () => {
    setup("true")
    const healthy = run(dir, ["doctor"])
    expect(healthy.status).toBe(0)
    // dirty the main checkout's tracked file
    writeFileSync(join(dir, "tracked.txt"), "tampered\n")
    const sick = run(dir, ["doctor"])
    expect(sick.status).toBe(1)
    expect(sick.stdout).toContain("FAIL")
  })

  test("doctor fails when a done lease leaves a worktree behind", () => {
    setup("true")
    claimCommitSubmit("doctor-done", { d: "y\n" }, "2026-11-02T10:00:00+00:00")
    // simulate a leftover: flip the lease to done by hand without removing the worktree
    const stateFile = join(dir, ".goal-loop", "coordinator", "state.json")
    const state = JSON.parse(readFileSync(stateFile, "utf8"))
    state.leases["doctor-done"].status = "done"
    writeFileSync(stateFile, JSON.stringify(state) + "\n")
    const sick = run(dir, ["doctor"])
    expect(sick.status).toBe(1)
    expect(sick.stdout).toContain("done lease doctor-done")
  })

  test("doctor fails on a done lease whose leftover worktree path is present but not a directory", () => {
    setup("true")
    claimCommitSubmit("doctor-done-loop", { d: "y\n" }, "2026-11-02T10:00:00+00:00")
    const stateFile = join(dir, ".goal-loop", "coordinator", "state.json")
    const state = JSON.parse(readFileSync(stateFile, "utf8"))
    state.leases["doctor-done-loop"].status = "done"
    writeFileSync(stateFile, JSON.stringify(state) + "\n")
    fileWorktreePath(join(dir, "worktree", "wt-doctor-done-loop"))
    const sick = run(dir, ["doctor"])
    // A looped leftover is still a leftover: `[ -d ]` alone reads it as absent and
    // doctor would report the done-lease check clean.
    expect(sick.status).toBe(1)
    expect(sick.stdout).toContain("done lease doctor-done-loop")
  })
})

describe("scratch-branch cleanup (merge-next)", () => {
  test("a green merge leaves no merge-check-* scratch branch behind (worktree is removed first)", () => {
    setup("true")
    const wtScratch = claimCommitSubmit("scratch-cleanup", { f: "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wtScratch, ["merge-next"])
    expect(result.status).toBe(0)
    expect(git(dir, ["branch", "--format=%(refname:short)", "--list", "merge-check-*"]).trim()).toBe("")
    expect(readdirSync(join(dir, "worktree")).filter((f) => f.startsWith("wt-merge-check-"))).toEqual([])
  })
})

describe("two agents, overlapping scopes, conflicting edits (requirement 8)", () => {
  test("no red merge, no lost bytes, loser gets a rebase path, winner lands green", () => {
    // released shared file both agents edit; the gate only passes once it contains "good"
    setup("grep -q good src/shared.txt")
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(dir, "src/shared.txt"), "good\nbase\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "shared base"], "2026-11-01T12:00:00+00:00")

    // agent A claims the shared scope and makes a green change
    expect(run(dir, ["claim", "agent-a", "--agent", "agent-a", "--paths", "src/**,SPEC.md"]).status).toBe(0)
    const wtA = join(dir, "worktree", "wt-agent-a")
    writeFileSync(join(wtA, "src/shared.txt"), "good\nalpha\n")
    git(wtA, ["add", "-A"])
    git(wtA, ["commit", "-q", "-m", "alpha"], "2026-11-02T09:00:00+00:00")

    // agent B claims the same shared scope (forced: paths overlap) and makes a conflicting change
    expect(run(dir, ["claim", "agent-b", "--agent", "agent-b", "--paths", "src/**,SPEC.md", "--force"]).status).toBe(0)
    const wtB = join(dir, "worktree", "wt-agent-b")
    writeFileSync(join(wtB, "src/shared.txt"), "good\nbeta\n")
    git(wtB, ["add", "-A"])
    git(wtB, ["commit", "-q", "-m", "beta"], "2026-11-02T10:00:00+00:00")
    // B also has uncommitted work in flight — the incident's exact scenario
    writeFileSync(join(wtB, "uncommitted-b.txt"), "half-finished redesign\n")

    // A submits and merges; lands green
    expect(run(wtA, ["submit"]).status).toBe(0)
    const mergeA = run(wtA, ["merge-next"])
    expect(mergeA.status).toBe(0)
    expect(git(dir, ["show", "dev:src/shared.txt"])).toContain("alpha")

    // B submits with --force: its in-flight uncommitted work is deliberately left behind (submit now refuses it
    // without --force). dev moved under it so merge-next aborts as stale with a rebase hint; dev untouched; B's bytes intact
    expect(run(wtB, ["submit", "--force"]).status).toBe(0)
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const mergeB = run(wtB, ["merge-next"])
    expect(mergeB.status).toBe(1)
    expect(mergeB.stderr).toContain("stale")
    expect(mergeB.stderr).toContain("rebase")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(readFileSync(join(wtB, "uncommitted-b.txt"), "utf8")).toBe("half-finished redesign\n")
    expect(lease("agent-b").status).toBe("submitted")

    // B follows the printed recovery: rebase onto dev, resolve, re-run the gate, merge again
    const rebase = gitAllowFail(wtB, ["rebase", "dev"])
    expect(rebase.status).not.toBe(0) // conflicts, as expected
    writeFileSync(join(wtB, "src/shared.txt"), "good\nalpha-and-beta\n")
    git(wtB, ["add", "src/shared.txt"])
    git(wtB, ["-c", "core.editor=true", "rebase", "--continue"])
    // the gate in B's worktree passes before the re-merge
    expect(spawnSync("grep", ["-q", "good", join(wtB, "src/shared.txt")]).status).toBe(0)
    const mergeB2 = run(wtB, ["merge-next"])
    expect(mergeB2.status).toBe(0)
    expect(git(dir, ["show", "dev:src/shared.txt"])).toContain("alpha-and-beta")
    expect(lease("agent-b").status).toBe("done")
    // B's half-finished redesign survived the whole pipeline, recoverable from the named ref
    expect(savedRefs().some((r) => r.includes("agent-b-"))).toBe(true)
    const ref = savedRefs().find((r) => r.includes("agent-b-"))!
    expect(git(dir, ["show", `${ref}^3:uncommitted-b.txt`])).toBe("half-finished redesign\n")
  })

  test("a red-gate merge from a conflicting agent never moves dev", () => {
    setup("grep -q good src/red.txt")
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(join(dir, "src/red.txt"), "good\nbase\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "base"], "2026-11-01T12:00:00+00:00")
    const wtRedAgent = claimCommitSubmit("red-agent", { "src/red.txt": "bad work\n" }, "2026-11-02T10:00:00+00:00", "src/**")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const merge = run(wtRedAgent, ["merge-next"])
    expect(merge.status).toBe(1)
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("red-agent").status).toBe("submitted")
    // and a follow-up good merge lands after the red one is fixed on the branch
    const wt = join(dir, "worktree", "wt-red-agent")
    writeFileSync(join(wt, "src/red.txt"), "good\nfixed\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "fix to green"], "2026-11-02T11:00:00+00:00")
    const merge2 = run(wtRedAgent, ["merge-next"])
    expect(merge2.status).toBe(0)
    expect(lease("red-agent").status).toBe("done")
    expect(git(dir, ["show", "dev:src/red.txt"])).toContain("fixed")
  })
})

describe("semantic and drift guards (Workstream CXIII)", () => {
  test("preflight blocks shared-module risk for a non-overlapping active lease even with --force", () => {
    setup("true")
    // The submitting lease's record is stashed for the trial merge, so seed the other active lease into the
    // COMMITTED state (that is exactly where a real parallel agent's lease lives during preflight).
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const seeded = JSON.parse(readFileSync(statePath, "utf8"))
    seeded.leases["sem-b"] = { status: "submitted", agent: "t", paths: "src/core/b.ts", branch: "wt/sem-b" }
    writeFileSync(statePath, JSON.stringify(seeded) + "\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "--amend", "--no-edit"], "2026-11-01T10:00:00+00:00")
    claimCommitSubmit("sem-a", { "src/core/a.ts": "a\n" }, "2026-11-02T10:00:00+00:00", "src/core/a.ts")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(join(dir, "worktree", "wt-sem-a"), ["merge-next", "--force"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("SEMANTIC-RISK")
    expect(result.stderr).toContain("sem-b")
    expect(result.stderr).toContain("src/core")
    expect(result.stderr).toContain("semantic conflict blocks landing")
    expect(result.stderr).toContain("refactor")
    expect(result.stderr).toContain("--force")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("sem-a").status).toBe("submitted")
    // A literal path overlap does NOT exist between the two scopes (that line goes to stdout).
    expect(result.stdout).toContain("no non-done lease overlaps this merge")
  })

  test("preflight lets the FIFO head land past a later-submitted lease sharing its module", () => {
    setup("true")
    // Queued behind the caller: the peer submitted later, so FIFO lands the caller first and
    // the peer rebases after. Hard-blocking here deadlocks both leases (neither can release).
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const seeded = JSON.parse(readFileSync(statePath, "utf8"))
    seeded.leases["fifo-b"] = { status: "submitted", agent: "t", paths: "test/plugin/b.test.ts", branch: "wt/fifo-b", submittedAt: "2099-01-01T00:00:00Z" }
    writeFileSync(statePath, JSON.stringify(seeded) + "\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "--amend", "--no-edit"], "2026-11-01T10:00:00+00:00")
    const wt = claimCommitSubmit("fifo-a", { "test/plugin/a.test.ts": "a\n" }, "2026-11-02T10:00:00+00:00", "test/plugin/a.test.ts")
    const result = run(wt, ["merge-next", "--target", "fifo-a", "--force"])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain("behind this merge in the FIFO queue")
    expect(result.stderr).toContain("fifo-b")
    expect(result.stderr).toContain("test/plugin")
    expect(result.stderr).not.toContain("SEMANTIC-RISK")
    expect(result.stdout).not.toContain("no shared-module semantic risk with active leases")
    expect(lease("fifo-a").status).toBe("done")
  })

  test("preflight still hard-blocks a lease queued ahead that shares its module", () => {
    setup("true")
    // Submitted earlier: it owns the next merge, so landing over it would jump the queue.
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const seeded = JSON.parse(readFileSync(statePath, "utf8"))
    seeded.leases["fifo-ahead"] = { status: "submitted", agent: "t", paths: "test/plugin/b.test.ts", branch: "wt/fifo-ahead", submittedAt: "2000-01-01T00:00:00Z" }
    writeFileSync(statePath, JSON.stringify(seeded) + "\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "--amend", "--no-edit"], "2026-11-01T10:00:00+00:00")
    const wt = claimCommitSubmit("fifo-late", { "test/plugin/a.test.ts": "a\n" }, "2026-11-02T10:00:00+00:00", "test/plugin/a.test.ts")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wt, ["merge-next", "--target", "fifo-late", "--force"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("SEMANTIC-RISK")
    expect(result.stderr).toContain("fifo-ahead")
    expect(result.stderr).toContain("semantic conflict blocks landing")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("fifo-late").status).toBe("submitted")
  })

  test("merge-next refuses a worktree that drifted past the submitted branch", () => {
    setup("true")
    const wt = claimCommitSubmit("drifted", { "drift.ts": "v1\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    // Detach first: committing on the checked-out branch would advance the branch tip too, so no drift would exist.
    git(wt, ["checkout", "--detach", "-q"])
    writeFileSync(join(wt, "drift.ts"), "v2\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "post-submit work"], "2026-11-02T11:00:00+00:00")
    const result = run(dir, ["merge-next", "--target", "drifted"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("worktree drift")
    // Regression: a submitted lease cannot be re-submitted (submit requires status "claimed").
    expect(result.stderr).toContain("cannot be re-submitted")
    expect(result.stderr).toContain("release + re-claim")
    expect(result.stderr).not.toContain("or re-submit them")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("drifted").status).toBe("submitted")
  })

  test("merge-next prints a post-merge health line on the landed tree", () => {
    setup("true")
    const wt = claimCommitSubmit("healthy", { "ok.ts": "ok\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("post-merge: health ok")
  })

  test("pre-existing untracked files do not count as post-merge dirt", () => {
    setup("true")
    writeFileSync(join(dir, "scratch-untracked.txt"), "not from the merge\n")
    const wt = claimCommitSubmit("untracked-health", { "ok.ts": "ok\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain("post-merge: health ok")
    expect(result.stderr).not.toContain("uncommitted change(s)")
  })

  test("an untracked file the merge would overwrite refuses before any merge work", () => {
    setup("true")
    const wt = claimCommitSubmit("collision", { "collide.txt": "from branch\n" }, "2026-11-02T10:00:00+00:00")
    writeFileSync(join(dir, "collide.txt"), "local untracked\n")
    const before = devTipOf()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("would overwrite untracked files")
    expect(result.stderr).toContain("collide.txt")
    expect(devTipOf()).toBe(before)
    expect(lease("collision")?.status).toBe("submitted")
  })
})

// merge-status / await-merge are read-only observability over the SAME flock+holder that
// merge-next uses. The helpers below simulate a real holder without starting a merge.
const waitFor = async (predicate: () => boolean, ms = 4000): Promise<boolean> => {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return false
}

const runAsync = (args: string[], extraEnv?: Record<string, string>, cwd = dir) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(SCRIPT, args, { cwd, env: { ...GIT_ENV, ...(extraEnv ?? {}) } })
    let out = ""
    let err = ""
    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", (chunk) => { out += chunk })
    child.stderr?.on("data", (chunk) => { err += chunk })
    child.on("close", (code) => resolve({ status: code ?? 0, stdout: out, stderr: err }))
  })

const mergeStatus = () => {
  const result = run(dir, ["merge-status"])
  expect(result.status).toBe(0)
  return JSON.parse(result.stdout)
}

/** Hold the existing merge-lock flock for `seconds`, writing a live holder while held. */
const holdLock = (seconds: number) => {
  const lockFile = join(dir, ".goal-loop", "coordinator", ".merge-lock-file")
  const holder = join(dir, ".goal-loop", "coordinator", ".merge-lock", "holder")
  mkdirSync(join(dir, ".goal-loop", "coordinator", ".merge-lock"), { recursive: true })
  return spawn("bash", [
    "-c",
    `exec 9<>${lockFile}; flock 9; printf 'slug=live-merge branch=wt/live-merge pid=%s started=%s\\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > ${holder}; sleep ${seconds}; rm -f ${holder}`,
  ], { env: GIT_ENV, stdio: "ignore" })
}

describe("a concurrent claim cannot be lost to merge-next's state snapshot", () => {
  test("a claim made between the stash snapshot and the HEAD restore survives both the restore and the replay", async () => {
    setup("true")
    // Claim + submit leave state.json dirty relative to HEAD, so merge-next takes the stash path.
    const wt = claimCommitSubmit("race-target", { "raced.txt": "land\n" }, "2026-11-02T10:00:00+00:00", "raced.txt")
    const marker = join(dir, ".goal-loop", "coordinator", ".stash-marker")

    const merge = runAsync(["merge-next"], {
      COORDINATOR_TEST_STATE_STASH_MARKER: marker,
      COORDINATOR_TEST_STATE_STASH_SLEEP: "1",
    }, wt)

    // Wait until merge-next has copied the live state into its stash and is paused before `git restore`.
    expect(await waitFor(() => existsSync(marker), 4000)).toBe(true)

    // Another agent claims a lease while the merge is between snapshot and restore.
    const concurrent = run(dir, ["claim", "concurrent-claim", "--agent", "other", "--paths", "other.txt"])
    expect(concurrent.status).toBe(0)

    const merged = await merge
    expect(merged.status).toBe(0)
    expect(lease("race-target")?.status).toBe("done")

    // The snapshot must not clobber a lease that was written after it. Before the fix, the
    // unlocked `git restore` overwrote the concurrent claim with HEAD and it vanished from state.
    expect(lease("concurrent-claim")?.status).toBe("claimed")
  })

  test("a submit made during the stash window queues without waiting and survives the restore as a full record", async () => {
    setup("true")
    const wt = claimCommitSubmit("race-target", { "raced.txt": "land\n" }, "2026-11-02T10:00:00+00:00", "raced.txt")
    // Second lease claimed and committed, but deliberately not submitted yet.
    expect(run(dir, ["claim", "concurrent-submit", "--agent", "other", "--paths", "other.txt"]).status).toBe(0)
    const wtOther = join(dir, "worktree", "wt-concurrent-submit")
    writeFileSync(join(wtOther, "other.txt"), "other\n")
    git(wtOther, ["add", "-A"])
    git(wtOther, ["commit", "-q", "-m", "other work"], "2026-11-02T10:01:00+00:00")
    const marker = join(dir, ".goal-loop", "coordinator", ".stash-marker")

    const merge = runAsync(["merge-next"], {
      COORDINATOR_TEST_STATE_STASH_MARKER: marker,
      COORDINATOR_TEST_STATE_STASH_SLEEP: "2",
    }, wt)

    // Merge-next has snapshotted live state and paused before the HEAD restore.
    expect(await waitFor(() => existsSync(marker), 4000)).toBe(true)

    // Submit must queue now (reading the snapshot), not wait out the peer's merge.
    const submitted = run(wtOther, ["submit"])
    expect(submitted.status).toBe(0)
    expect(submitted.stderr).toContain("submitting without waiting")

    const merged = await merge
    expect(merged.status).toBe(0)
    expect(lease("race-target")?.status).toBe("done")

    // The replayed record must be complete, not a partial {status, submittedAt} shell:
    // claimed fields (agent, paths, branch) come from the pre-merge snapshot.
    const record = lease("concurrent-submit")
    expect(record?.status).toBe("submitted")
    expect(record?.agent).toBe("other")
    expect(record?.paths).toBe("other.txt")
    expect(record?.branch).toBe("wt/concurrent-submit")
    expect(typeof record?.submittedAt).toBe("string")
  })
})

describe("merge-status / await-merge / merge-next --wait (read-only merge lock view)", () => {
  test("merge-status is JSON with the four documented fields and a clear recommendation when free", () => {
    setup("true")
    const status = mergeStatus()
    expect(status.mergeInProgress).toBe(false)
    expect(status.holder).toBeNull()
    expect(status.ageSeconds).toBe(0)
    expect(typeof status.recommendation).toBe("string")
    expect(status.recommendation).toContain("no merge in progress")
  })

  test("merge-status on a fresh repo (no state file yet) writes no state and takes no lock", () => {
    setup("true")
    // setup() pre-creates state.json; a fresh repo has none — that first-init
    // path is where ensure_state used to create state.json + .state.lock,
    // contradicting the read-only promise in the help text.
    const statePath = join(dir, ".goal-loop", "coordinator", "state.json")
    const lockPath = join(dir, ".goal-loop", "coordinator", ".state.lock")
    const mergeLockFile = join(dir, ".goal-loop", "coordinator", ".merge-lock-file")
    rmSync(statePath)

    const fresh = run(dir, ["merge-status"])
    expect(fresh.status, fresh.stderr + fresh.stdout).toBe(0)
    const parsed = JSON.parse(fresh.stdout)
    expect(parsed.mergeInProgress).toBe(false)
    expect(parsed.holder).toBeNull()
    expect(parsed.recommendation).toContain("no merge in progress")
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)
    expect(existsSync(mergeLockFile)).toBe(false)

    // A present-but-malformed state file still fails closed and is left untouched.
    writeFileSync(statePath, "not json\n")
    const corrupt = run(dir, ["merge-status"])
    expect(corrupt.status).not.toBe(0)
    expect(corrupt.stderr).toContain("malformed")
    expect(readFileSync(statePath, "utf8")).toBe("not json\n")
    expect(existsSync(lockPath)).toBe(false)
  })

  test("await-merge on a fresh repo (no state file yet) writes no state and takes no lock", () => {
    setup("true")
    // setup() pre-creates state.json; a fresh repo has none — that first-init
    // path is where ensure_state used to create state.json + .state.lock,
    // contradicting the observe-only promise in docs/parallel-work.md
    // ("merge-status and await-merge only observe and wait on the lock").
    // merge_status_json already reads a proved-absent state as clear.
    const statePath = join(dir, ".goal-loop", "coordinator", "state.json")
    const lockPath = join(dir, ".goal-loop", "coordinator", ".state.lock")
    const mergeLockFile = join(dir, ".goal-loop", "coordinator", ".merge-lock-file")
    rmSync(statePath)

    const fresh = run(dir, ["await-merge", "--timeout", "0"])
    expect(fresh.status, fresh.stderr + fresh.stdout).toBe(0)
    const parsed = JSON.parse(fresh.stdout)
    expect(parsed.mergeInProgress).toBe(false)
    expect(parsed.holder).toBeNull()
    expect(parsed.recommendation).toContain("no merge in progress")
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)
    expect(existsSync(mergeLockFile)).toBe(false)

    // A present-but-malformed state file still fails closed and is left untouched.
    writeFileSync(statePath, "not json\n")
    const corrupt = run(dir, ["await-merge", "--timeout", "0"])
    expect(corrupt.status).not.toBe(0)
    expect(corrupt.stderr).toContain("malformed")
    expect(readFileSync(statePath, "utf8")).toBe("not json\n")
    expect(existsSync(lockPath)).toBe(false)
  })

  test("concurrent readers agree while a live holder holds the existing flock; await waits, then clears", async () => {
    setup("true")
    const holder = holdLock(2)
    try {
      expect(await waitFor(() => existsSyncHolder(dir))).toBe(true)
      const [a, b] = await Promise.all([runAsync(["merge-status"]), runAsync(["merge-status"])])
      expect(a.status).toBe(0)
      expect(b.status).toBe(0)
      expect(JSON.parse(a.stdout)).toEqual(JSON.parse(b.stdout))
      const live = JSON.parse(a.stdout)
      expect(live.mergeInProgress).toBe(true)
      expect(live.holder).toBe("live-merge")
      expect(live.recommendation).toContain("await-merge")

      // While held, await-merge times out and still prints the live status as JSON.
      const waited = await runAsync(["await-merge", "--timeout", "0"])
      expect(waited.status).toBe(1)
      expect(JSON.parse(waited.stdout).mergeInProgress).toBe(true)
      expect(waited.stderr).toContain("timed out")

      // Once the holder releases the flock and removes its record, the same call succeeds.
      await new Promise<void>((resolve) => holder.on("exit", () => resolve()))
      const after = mergeStatus()
      expect(after.mergeInProgress).toBe(false)
      const done = await runAsync(["await-merge", "--timeout", "3"])
      expect(done.status).toBe(0)
      expect(JSON.parse(done.stdout).mergeInProgress).toBe(false)
    } finally {
      if (!holder.killed) holder.kill()
    }
  })

  test("a dead holder is reported as stale and does not block await-merge", async () => {
    setup("true")
    mkdirSync(join(dir, ".goal-loop", "coordinator", ".merge-lock"), { recursive: true })
    const started = new Date(Date.now() - 10_000).toISOString()
    writeFileSync(join(dir, ".goal-loop", "coordinator", ".merge-lock", "holder"),
      `slug=dead-merge branch=wt/dead-merge pid=999999 started=${started}\n`)
    const status = mergeStatus()
    expect(status.mergeInProgress).toBe(true)
    expect(status.holder).toBe("dead-merge")
    expect(status.ageSeconds).toBeGreaterThanOrEqual(9)
    expect(status.recommendation).toContain("dead pid")
    expect(status.recommendation).toContain("999999")
    // Dead pid + free flock: await-merge returns immediately rather than hanging.
    const awaited = await runAsync(["await-merge", "--timeout", "0"])
    expect(awaited.status).toBe(0)
    expect(JSON.parse(awaited.stdout).mergeInProgress).toBe(true)
  })

  test("a holder past the 60-minute reclaim window is labelled stale", () => {
    setup("true")
    mkdirSync(join(dir, ".goal-loop", "coordinator", ".merge-lock"), { recursive: true })
    const started = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    writeFileSync(join(dir, ".goal-loop", "coordinator", ".merge-lock", "holder"),
      `slug=old-merge branch=wt/old-merge pid=${process.pid} started=${started}\n`)
    const status = mergeStatus()
    expect(status.mergeInProgress).toBe(true)
    expect(status.holder).toBe("old-merge")
    expect(status.ageSeconds).toBeGreaterThan(3600)
    expect(status.recommendation).toContain("stale")
    expect(status.recommendation).toContain("3600s")
  })

  test("merge-next --wait is a thin alias: it merges normally when the lock is free", () => {
    setup("true")
    const wt = claimCommitSubmit("waited", { "w.txt": "w\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next", "--wait"])
    expect(result.status).toBe(0)
    expect(lease("waited").status).toBe("done")
    expect(run(dir, ["merge-next", "--help"]).stdout).toContain("--wait")
  })
})

describe("presence-unknown merge gates fail closed", () => {
  // A relative self-symlink stays a loop (ELOOP) in every checkout: `[ -f ]`/`[ -d ]` follow
  // it and read absent, so a gate keyed on those probes was silently skipped and the merge
  // landed. Unknown presence must reach the gate and fail there instead.
  const claimLoopCommitSubmit = (slug: string, rel: string, extra: Record<string, string> = {}) => {
    expect(run(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", `wt-${slug}`)
    for (const [extraRel, content] of Object.entries(extra)) {
      const target = join(wt, extraRel)
      mkdirSync(join(target, ".."), { recursive: true })
      writeFileSync(target, content)
    }
    const target = join(wt, rel)
    mkdirSync(join(target, ".."), { recursive: true })
    rmSync(target, { force: true, recursive: true })
    symlinkSync(basename(target), target)
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", `loop ${rel}`], "2026-11-02T10:00:00+00:00")
    // These fixtures target merge-next presence probes, not submit's hygiene preflight.
    expect(run(wt, ["submit", "--no-hygiene"]).status).toBe(0)
    return wt
  }

  const devBefore = () => git(dir, ["rev-parse", "dev"]).trim()

  test("a looped package.json refuses instead of skipping the check gate", () => {
    setup("true")
    const wt = claimLoopCommitSubmit("loop-manifest", "package.json")
    const before = devBefore()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("declares no check script")
    expect(devBefore()).toBe(before)
    expect(lease("loop-manifest")?.status).toBe("submitted")
  })

  test("a looped spec-check script runs and fails instead of being skipped as not present", () => {
    setup("true")
    const wt = claimLoopCommitSubmit("loop-spec", "script/gate/spec-check.ts")
    const before = devBefore()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("spec-check failed")
    expect(devBefore()).toBe(before)
    expect(lease("loop-spec")?.status).toBe("submitted")
  })

  test("a looped docs-auto script fails the merge instead of being skipped", () => {
    setup("true")
    const wt = claimLoopCommitSubmit("loop-docs-auto", "script/gate/docs-auto.ts")
    const before = devBefore()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("docs-auto failed")
    expect(devBefore()).toBe(before)
    expect(lease("loop-docs-auto")?.status).toBe("submitted")
  })

  test("a looped docs-watch script fails the merge instead of being skipped", () => {
    setup("true")
    const wt = claimLoopCommitSubmit("loop-docs-watch", "script/gate/docs-watch.ts")
    const before = devBefore()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("docs-watch once failed")
    expect(devBefore()).toBe(before)
    expect(lease("loop-docs-watch")?.status).toBe("submitted")
  })

  test("a looped changelog page still runs the advancement gate instead of skipping it", () => {
    setup("true")
    const wt = claimLoopCommitSubmit("loop-changelog", "docs/changelog.html", {
      "test/new.test.ts": "test('new', () => {})\n",
    })
    const before = devBefore()
    const result = run(wt, ["merge-next"])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain("advancement checklist is NO")
    expect(devBefore()).toBe(before)
    expect(lease("loop-changelog")?.status).toBe("submitted")
  })

  test("a state stash replaced by a loop symlink during merge is a restore error, never a silent done", async () => {
    setup("true")
    const wt = claimCommitSubmit("loop-stash", { "landed.txt": "land\n" }, "2026-11-02T10:00:00+00:00", "landed.txt")
    const marker = join(dir, ".goal-loop", "coordinator", ".stash-marker")
    const merge = runAsync(["merge-next"], {
      COORDINATOR_TEST_STATE_STASH_MARKER: marker,
      COORDINATOR_TEST_STATE_STASH_SLEEP: "1",
    }, wt)
    expect(await waitFor(() => existsSync(marker), 4000)).toBe(true)
    const stashPath = readFileSync(join(dir, ".goal-loop/coordinator/.merge-lock/state-stash"), "utf8").trim()
    rmSync(stashPath, { force: true })
    symlinkSync(stashPath, stashPath)
    const merged = await merge
    // The restore must fail loudly and keep the stash, not flip the lease done on the
    // HEAD-reset copy (which would lose leases claimed during the merge window). The submitted
    // record lived only in the stash, so live state cannot show it — never "done" is the pin.
    expect(merged.status).not.toBe(0)
    expect(merged.stderr).toContain("could not restore")
    expect(lease("loop-stash")?.status).not.toBe("done")
    expect(lstatSync(stashPath).isSymbolicLink()).toBe(true)
  })
})

function existsSyncHolder(root: string): boolean {
  try {
    return readFileSync(join(root, ".goal-loop", "coordinator", ".merge-lock", "holder"), "utf8").includes("live-merge")
  } catch {
    return false
  }
}

/** Claim in the fixture, delete one tracked path (or add extras), commit, submit. */
const claimDeleteCommitSubmit = (slug: string, deletedRel: string) => {
  expect(run(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
  const wt = join(dir, "worktree", `wt-${slug}`)
  rmSync(join(wt, deletedRel), { recursive: true, force: true })
  git(wt, ["add", "-A"])
  git(wt, ["commit", "-q", "-m", `delete ${deletedRel}`], "2026-11-02T10:00:00+00:00")
  expect(run(wt, ["submit"]).status).toBe(0)
  return wt
}

const devTipOf = () => git(dir, ["rev-parse", "dev"]).trim()

describe("fail-closed residuals (coordinator-fail-closed)", () => {
  test("a branch that deleted script/gate/spec-check.ts refuses instead of skipping the count probe", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(join(dir, "script", "gate", "spec-check.ts"), "process.stdout.write('spec-check: ok\\n')\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "spec probe fixture"])
    const wt = claimDeleteCommitSubmit("delete-spec-probe", "script/gate/spec-check.ts")
    const before = devTipOf()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merged tree lost script/gate/spec-check.ts")
    expect(devTipOf()).toBe(before)
    expect(lease("delete-spec-probe")?.status).toBe("submitted")
  })

  test("a branch that deleted script/gate/docs-watch.ts refuses instead of skipping regeneration", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(join(dir, "script", "gate", "docs-watch.ts"), "process.exit(0)\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "docs-watch fixture"])
    const wt = claimDeleteCommitSubmit("delete-docs-watch", "script/gate/docs-watch.ts")
    const before = devTipOf()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merged tree lost script/gate/docs-watch.ts")
    expect(devTipOf()).toBe(before)
    expect(lease("delete-docs-watch")?.status).toBe("submitted")
  })

  test("a branch that deleted package.json refuses at the gate instead of skipping it as check-less", () => {
    setup("true")
    const wt = claimDeleteCommitSubmit("delete-manifest", "package.json")
    const before = devTipOf()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("declares no check script")
    expect(devTipOf()).toBe(before)
    expect(lease("delete-manifest")?.status).toBe("submitted")
  })

  test("the merged-tree gate runs without the outer merge's COORDINATOR_SKIP_* switches", () => {
    // The fixture check sees the env the gate child inherits. The outer merge
    // legitimately runs with COORDINATOR_SKIP_DOCS_WATCH=1 above (its own
    // phases honour it); the check it evals on the merged tree must not, or a
    // check script (or nested coordinator suite) validates with the outer
    // merge's skips applied. Pre-fix this fails the gate; post-fix it lands.
    setup('test -z "${COORDINATOR_SKIP_DOCS_WATCH:-}"')
    const wt = claimCommitSubmit("gate-env-scrub", { "landed.txt": "x\n" }, "2026-11-02T10:00:00+00:00", "landed.txt")
    const before = devTipOf()
    const result = run(wt, ["merge-next"], { COORDINATOR_SKIP_DOCS_WATCH: "1" })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("green on merged tree")
    expect(devTipOf()).not.toBe(before)
    expect(lease("gate-env-scrub")?.status).toBe("done")
  })

  test("the test-process preload scrubs the same control switches the gate child drops", () => {
    // The direct-run counterpart of the gate-child scrub above: the helpers
    // here spread process.env into GIT_ENV, so an ambient COORDINATOR_SKIP_*
    // in the shell that launched `bun test` would disable the inner guards
    // this suite pins. The preload (test/bunfig.toml + root [test]) deletes
    // the switches before any test file captures its env; per-spawn
    // overrides in run() still apply. The list mirrors merge-next.sh's unset.
    expect([...COORDINATOR_CONTROL_ENV_VARS]).toEqual([
      "COORDINATOR_SKIP_SPEC_WRITE",
      "COORDINATOR_SKIP_CHANGELOG_FOLD",
      "COORDINATOR_SKIP_DOCS_AUTO",
      "COORDINATOR_SKIP_DOCS_WATCH",
      "COORDINATOR_SKIP_TERM_MIGRATION",
      "COORDINATOR_CHECK_CMD",
      "CHECK_COMMAND",
      "COORDINATOR_TEST_FF_FAIL",
    ])
    const env: NodeJS.ProcessEnv = { PATH: "/bin", HOME: "/home/test" }
    for (const name of COORDINATOR_CONTROL_ENV_VARS) env[name] = "1"
    expect(scrubCoordinatorControlEnv(env)).toBe(env)
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/test" })
    const saved = process.env.COORDINATOR_SKIP_DOCS_WATCH
    try {
      process.env.COORDINATOR_SKIP_DOCS_WATCH = "1"
      scrubCoordinatorControlEnv()
      expect({ ...process.env }.COORDINATOR_SKIP_DOCS_WATCH).toBeUndefined()
    } finally {
      if (saved === undefined) delete process.env.COORDINATOR_SKIP_DOCS_WATCH
      else process.env.COORDINATOR_SKIP_DOCS_WATCH = saved
    }
  })

  test("a failed state restore on the fail() release path is loud and keeps the lock evidence", async () => {
    setup("false")
    const wt = claimCommitSubmit("restore-fail-release", { "landed.txt": "x\n" }, "2026-11-02T10:00:00+00:00", "landed.txt")
    const marker = join(dir, ".goal-loop", "coordinator", ".stash-marker")
    const merge = runAsync(["merge-next"], {
      COORDINATOR_TEST_STATE_STASH_MARKER: marker,
      COORDINATOR_TEST_STATE_STASH_SLEEP: "1",
    }, wt)
    expect(await waitFor(() => existsSync(marker), 4000)).toBe(true)
    const stashPath = readFileSync(join(dir, ".goal-loop/coordinator/.merge-lock/state-stash"), "utf8").trim()
    rmSync(stashPath, { force: true })
    symlinkSync(stashPath, stashPath)
    const merged = await merge
    // The gate failure reaches fail(), whose release must surface the restore error
    // (not read as a clean release) and leave holder/stash evidence for recovery.
    expect(merged.status).toBe(1)
    expect(merged.stderr).toContain("could not restore live coordinator state on merge release")
    expect(lstatSync(stashPath).isSymbolicLink()).toBe(true)
    expect(existsSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"))).toBe(true)
    expect(readFileSync(join(dir, ".goal-loop/coordinator/.merge-lock-file"), "utf8")).toContain("slug=restore-fail-release")
  }, 20000)

  test("merge_lock_free without flock falls back to holder liveness instead of reporting a fresh lock clear", () => {
    setup("true")
    const lockDir = join(dir, ".goal-loop", "coordinator", ".merge-lock")
    mkdirSync(lockDir, { recursive: true })
    const nowIso = new Date().toISOString().replace(/\.\d+Z$/, "Z")
    writeFileSync(join(lockDir, "holder"), `slug=ghost-merge branch=wt/ghost-merge started=${nowIso}\n`)

    // Control: with flock available, nobody holds it, so the pid-less record is stale-only.
    const withFlock = run(dir, ["merge-status"])
    expect(withFlock.status).toBe(0)
    expect(JSON.parse(withFlock.stdout).mergeInProgress).toBe(false)

    // Same tree, PATH without flock: acquisition serialises on the mkdir dir, so a fresh
    // dir must read as held — never advertised clear while a merge may be writing it.
    const binDir = join(dir, "no-flock-bin")
    mkdirSync(binDir, { recursive: true })
    for (const srcDir of ["/usr/bin", "/bin"]) {
      for (const entry of readdirSync(srcDir)) {
        if (entry === "flock") continue
        const dest = join(binDir, entry)
        if (!existsSync(dest)) {
          try { symlinkSync(join(srcDir, entry), dest) } catch { /* dangling or raced entry: not needed */ }
        }
      }
    }
    expect(existsSync(join(binDir, "flock"))).toBe(false)
    const withoutFlock = run(dir, ["merge-status"], { PATH: binDir })
    expect(withoutFlock.status).toBe(0)
    const held = JSON.parse(withoutFlock.stdout)
    expect(held.mergeInProgress).toBe(true)
    expect(held.holder).toBe("ghost-merge")
    expect(held.recommendation).toContain("holder pid unknown")

    // A holder past the stale window still reads free without flock (no false-hold forever):
    // backdate both the recorded start and the lock dir mtime beyond STALE_SECONDS (3600).
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000)
    writeFileSync(join(lockDir, "holder"), `slug=ghost-merge branch=wt/ghost-merge started=${twoHoursAgo.toISOString().replace(/\.\d+Z$/, "Z")}\n`)
    utimesSync(lockDir, twoHoursAgo, twoHoursAgo)
    const stale = run(dir, ["merge-status"], { PATH: binDir })
    expect(stale.status).toBe(0)
    expect(JSON.parse(stale.stdout).mergeInProgress).toBe(false)

    // Unknown time must never read as ancient time. `stat -c %Y` is GNU-only and
    // `date -d` is GNU-only: on a BSD userland both fail, and folding that failure
    // to epoch 0 advertises a fresh lock as stale ("free") or a fresh start as
    // 55 years old. Simulate each userland with a PATH shim over the real tools:
    // the BSD stat shim rejects -c and answers -f %m from the real stat; the BSD
    // date shim rejects -d and answers -j -f by delegating the actual conversion
    // to the real (GNU) date. The fail shim rejects every stat.
    const stampHolder = (startedAt: Date, dirTime: Date) => {
      writeFileSync(
        join(lockDir, "holder"),
        `slug=ghost-merge branch=wt/ghost-merge started=${startedAt.toISOString().replace(/\.\d+Z$/, "Z")}\n`,
      )
      utimesSync(lockDir, dirTime, dirTime)
    }
    const realStat = spawnSync("sh", ["-c", "command -v stat"], { encoding: "utf8" }).stdout.trim()
    const realDate = spawnSync("sh", ["-c", "command -v date"], { encoding: "utf8" }).stdout.trim()
    const statShimDir = join(dir, "bsd-stat-bin")
    mkdirSync(statShimDir, { recursive: true })
    writeFileSync(join(statShimDir, "stat"), [
      "#!/bin/bash",
      `real_stat="${realStat}"`,
      'if [ "${FAKE_STAT_MODE:-}" = "fail" ]; then exit 1; fi',
      'if [ "${FAKE_STAT_MODE:-}" = "bsd" ]; then',
      '  if [ "$1" = "-c" ]; then exit 1; fi',
      '  if [ "$1" = "-f" ]; then exec "$real_stat" -c %Y "$3"; fi',
      "fi",
      'exec "$real_stat" "$@"',
      "",
    ].join("\n"))
    chmodSync(join(statShimDir, "stat"), 0o755)
    const dateShimDir = join(dir, "bsd-date-bin")
    mkdirSync(dateShimDir, { recursive: true })
    writeFileSync(join(dateShimDir, "date"), [
      "#!/bin/bash",
      `real_date="${realDate}"`,
      "args=(\"$@\")",
      "for ((i = 0; i < ${#args[@]}; i++)); do",
      '  if [ "${args[i]}" = "-d" ]; then exit 1; fi',
      '  if [ "${args[i]}" = "-j" ]; then exec "$real_date" -u -d "${args[i + 3]}" +%s; fi',
      "done",
      'exec "$real_date" "$@"',
      "",
    ].join("\n"))
    chmodSync(join(dateShimDir, "date"), 0o755)

    // BSD stat (no -c): a fresh dir still reads held via -f %m, never free via 0.
    stampHolder(new Date(), new Date())
    const bsdStatFresh = run(dir, ["merge-status"], { PATH: `${statShimDir}:${binDir}`, FAKE_STAT_MODE: "bsd" })
    expect(bsdStatFresh.status).toBe(0)
    expect(JSON.parse(bsdStatFresh.stdout).mergeInProgress).toBe(true)

    // Stat wholly absent: mtime unknown (0) means the age cannot be proved past
    // the stale window, so a fresh-undated holder still reads held.
    const statlessFresh = run(dir, ["merge-status"], { PATH: `${statShimDir}:${binDir}`, FAKE_STAT_MODE: "fail" })
    expect(statlessFresh.status).toBe(0)
    expect(JSON.parse(statlessFresh.stdout).mergeInProgress).toBe(true)

    // BSD date (no -d): a fresh start parses through -j -f and reads held...
    stampHolder(new Date(), new Date())
    const bsdDateFresh = run(dir, ["merge-status"], { PATH: `${dateShimDir}:${binDir}` })
    expect(bsdDateFresh.status).toBe(0)
    expect(JSON.parse(bsdDateFresh.stdout).mergeInProgress).toBe(true)

    // ...and a start backdated past the stale window reads free even with a fresh
    // dir mtime, proving the fallback really parsed the recorded start.
    stampHolder(twoHoursAgo, new Date())
    const bsdDateStale = run(dir, ["merge-status"], { PATH: `${dateShimDir}:${binDir}` })
    expect(bsdDateStale.status).toBe(0)
    expect(JSON.parse(bsdDateStale.stdout).mergeInProgress).toBe(false)
  })
})

describe("git-probe unknowns fail closed (merge-next-git-probe-unknowns)", () => {
  test("a failed merge-base probe refuses instead of skipping the stale-base guard", () => {
    setup("true")
    const wt = claimCommitSubmit("stale-guard-probe", { "probe.txt": "x\n" }, "2026-11-02T10:00:00+00:00")
    const before = devTipOf()
    const mergeBaseMerge = run(wt, ["merge-next"], failingGitShim("merge-base"))
    expect(mergeBaseMerge.status).toBe(1)
    expect(mergeBaseMerge.stderr).toContain("could not read")
    expect(devTipOf()).toBe(before)
    expect(lease("stale-guard-probe")?.status).toBe("submitted")
  })

  test("a failed dev-tip probe refuses instead of skipping the stale-base guard", () => {
    setup("true")
    const wt = claimCommitSubmit("dev-tip-probe", { "probe.txt": "x\n" }, "2026-11-02T10:00:00+00:00")
    const before = devTipOf()
    const devTipMerge = run(wt, ["merge-next"], failingGitShim("rev-parse dev"))
    expect(devTipMerge.status).toBe(1)
    expect(devTipMerge.stderr).toContain("could not read")
    expect(devTipOf()).toBe(before)
    expect(lease("dev-tip-probe")?.status).toBe("submitted")
  })

  test("an unreadable worktree HEAD refuses instead of skipping the drift guard", () => {
    setup("true")
    const wt = claimCommitSubmit("drift-probe", { "probe.txt": "x\n" }, "2026-11-02T10:00:00+00:00")
    const before = devTipOf()
    const driftMerge = run(wt, ["merge-next"], failingGitShim("wt-drift-probe rev-parse HEAD"))
    expect(driftMerge.status).toBe(1)
    expect(driftMerge.stderr).toContain("could not read the worktree HEAD")
    expect(devTipOf()).toBe(before)
    expect(lease("drift-probe")?.status).toBe("submitted")
  })

  test("a failed spec-check presence probe refuses instead of reading unknown as never-carried", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(join(dir, "script", "gate", "spec-check.ts"), "process.stdout.write('spec-check: ok\\n')\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "spec probe fixture"])
    const wt = claimDeleteCommitSubmit("spec-probe-unknown", "script/gate/spec-check.ts")
    const before = devTipOf()
    const specProbeMerge = run(wt, ["merge-next"], failingGitShim("spec-check.ts"))
    expect(specProbeMerge.status).toBe(1)
    expect(specProbeMerge.stderr).toContain("could not verify whether script/gate/spec-check.ts existed")
    expect(devTipOf()).toBe(before)
    expect(lease("spec-probe-unknown")?.status).toBe("submitted")
  })

  test("a failed docs-watch presence probe refuses instead of reading unknown as never-carried", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(join(dir, "script", "gate", "docs-watch.ts"), "process.exit(0)\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "docs-watch fixture"])
    const wt = claimDeleteCommitSubmit("docs-watch-probe-unknown", "script/gate/docs-watch.ts")
    const before = devTipOf()
    const docsWatchMerge = run(wt, ["merge-next"], failingGitShim("docs-watch.ts"))
    expect(docsWatchMerge.status).toBe(1)
    expect(docsWatchMerge.stderr).toContain("could not verify whether script/gate/docs-watch.ts existed")
    expect(devTipOf()).toBe(before)
    expect(lease("docs-watch-probe-unknown")?.status).toBe("submitted")
  })

  test("a failed package.json presence probe refuses instead of landing without a check gate", () => {
    setup("true")
    const wt = claimDeleteCommitSubmit("manifest-probe-unknown", "package.json")
    const before = devTipOf()
    const manifestMerge = run(wt, ["merge-next"], failingGitShim("package.json"))
    expect(manifestMerge.status).toBe(1)
    expect(manifestMerge.stderr).toContain("could not verify whether package.json existed")
    expect(devTipOf()).toBe(before)
    expect(lease("manifest-probe-unknown")?.status).toBe("submitted")
  })

  test("a failed post-merge status is warned as unknown, never printed as health ok", () => {
    setup("true")
    const wt = claimCommitSubmit("health-probe", { "probe.txt": "x\n" }, "2026-11-02T10:00:00+00:00")
    const before = devTipOf()
    const healthMerge = run(wt, ["merge-next"], failingGitShim(`${dir} status --porcelain`))
    expect(healthMerge.status).toBe(0)
    expect(healthMerge.stdout).not.toContain("post-merge: health ok")
    expect(healthMerge.stderr).toContain("post-merge: WARNING: could not inspect")
    expect(devTipOf()).not.toBe(before)
    expect(lease("health-probe")?.status).toBe("done")
  })
})

describe("coordinator state-read unknowns fail closed (coordinator-state-read-unknowns)", () => {
  test("an unreadable FIFO head refuses instead of landing a non-head lease", () => {
    setup("true")
    claimCommitSubmit("older-head", { "older.txt": "o\n" }, "2026-11-02T10:00:00+00:00", "older.txt")
    const youngerWt = claimCommitSubmit("younger-tail", { "younger.txt": "y\n" }, "2026-11-02T10:01:00+00:00", "younger.txt")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases["older-head"] = "junk"
    writeFileSync(statePath, JSON.stringify(state) + "\n")
    const before = devTipOf()
    const fifoMerge = run(youngerWt, ["merge-next"])
    expect(fifoMerge.status).toBe(1)
    expect(fifoMerge.stderr).toContain("could not determine the FIFO head")
    expect(devTipOf()).toBe(before)
    expect(lease("younger-tail")?.status).toBe("submitted")
  })

  test("the no-target error names the FIFO head, not the first inserted submitted lease", () => {
    setup("true")
    claimCommitSubmit("inserted-first", { "first.txt": "f\n" }, "2026-11-02T10:00:00+00:00", "first.txt")
    claimCommitSubmit("submitted-earlier", { "earlier.txt": "e\n" }, "2026-11-02T10:01:00+00:00", "earlier.txt")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases["inserted-first"].submittedAt = "2026-11-03T10:01:00Z"
    state.leases["submitted-earlier"].submittedAt = "2026-11-03T10:00:00Z"
    writeFileSync(statePath, JSON.stringify(state) + "\n")
    const result = run(dir, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merge-next must target a lease explicitly")
    expect(result.stderr).toContain("(submitted: submitted-earlier)")
    expect(result.stderr).not.toContain("(submitted: inserted-first)")
  })

  test("bookkeeping warns when the unmerged count for a committed-only lease cannot be read", () => {
    setup("true")
    expect(run(dir, ["claim", "extra", "--agent", "t", "--paths", "."]).status).toBe(0)
    const extraWt = join(dir, "worktree", "wt-extra")
    writeFileSync(join(extraWt, "extra.txt"), "e\n")
    git(extraWt, ["add", "-A"])
    git(extraWt, ["commit", "-q", "-m", "extra work"], "2026-11-02T10:00:00+00:00")
    git(dir, ["add", ".goal-loop/coordinator/state.json"])
    git(dir, ["commit", "-q", "-m", "commit extra lease record"], "2026-11-02T10:05:00+00:00")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const liveState = JSON.parse(readFileSync(statePath, "utf8"))
    delete liveState.leases.extra
    writeFileSync(statePath, JSON.stringify(liveState) + "\n")
    const targetWt = claimCommitSubmit("target", { "target.txt": "t\n" }, "2026-11-02T10:06:00+00:00")
    const aheadShim = failingGitShim("rev-list --count dev..wt/extra")
    const bookkeepingMerge = run(targetWt, ["merge-next"], aheadShim)
    expect(bookkeepingMerge.status).toBe(0)
    expect(bookkeepingMerge.stderr).toContain("could not count unmerged commits for committed-only lease extra")
    const committedState = JSON.parse(git(dir, ["show", "dev:.goal-loop/coordinator/state.json"]))
    expect(committedState.leases.target?.status).toBe("done")
    expect(committedState.leases.extra).toBeUndefined()
  })

  test("bookkeeping warns when a committed-only lease record cannot be read", () => {
    setup("true")
    expect(run(dir, ["claim", "extra", "--agent", "t", "--paths", "."]).status).toBe(0)
    const extraWt = join(dir, "worktree", "wt-extra")
    writeFileSync(join(extraWt, "extra.txt"), "e\n")
    git(extraWt, ["add", "-A"])
    git(extraWt, ["commit", "-q", "-m", "extra work"], "2026-11-02T10:00:00+00:00")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const committedState = JSON.parse(readFileSync(statePath, "utf8"))
    committedState.leases.extra = "junk"
    writeFileSync(statePath, JSON.stringify(committedState) + "\n")
    git(dir, ["add", ".goal-loop/coordinator/state.json"])
    git(dir, ["commit", "-q", "-m", "commit junk extra lease record"], "2026-11-02T10:05:00+00:00")
    const liveState = JSON.parse(readFileSync(statePath, "utf8"))
    delete liveState.leases.extra
    writeFileSync(statePath, JSON.stringify(liveState) + "\n")
    const targetWt = claimCommitSubmit("target", { "target.txt": "t\n" }, "2026-11-02T10:06:00+00:00")
    const recordMerge = run(targetWt, ["merge-next"])
    expect(recordMerge.status).toBe(0)
    expect(recordMerge.stderr).toContain("could not read committed-only lease extra")
    expect(lease("target")?.status).toBe("done")
  })
})

describe("landing-gate and bookkeeping reads that cannot answer (landing-gate-unknowns)", () => {
  const jqShimFailing = (needle: string) => {
    const shimDir = join(dir, "jq-shim")
    mkdirSync(shimDir, { recursive: true })
    const realJq = spawnSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim()
    writeFileSync(join(shimDir, "jq"), `#!/bin/sh\ncase "$*" in *"${needle}"*) exit 5;; esac\nexec "${realJq}" "$@"\n`)
    chmodSync(join(shimDir, "jq"), 0o755)
    return { PATH: `${shimDir}:${process.env.PATH ?? ""}` }
  }

  test("bookkeeping warns when committed-only leases cannot be enumerated", () => {
    setup("true")
    expect(run(dir, ["claim", "extra", "--agent", "t", "--paths", "."]).status).toBe(0)
    const extraWt = join(dir, "worktree", "wt-extra")
    writeFileSync(join(extraWt, "extra.txt"), "e\n")
    git(extraWt, ["add", "-A"])
    git(extraWt, ["commit", "-q", "-m", "extra work"], "2026-11-02T10:00:00+00:00")
    git(dir, ["add", ".goal-loop/coordinator/state.json"])
    git(dir, ["commit", "-q", "-m", "commit extra lease record"], "2026-11-02T10:05:00+00:00")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const liveState = JSON.parse(readFileSync(statePath, "utf8"))
    delete liveState.leases.extra
    writeFileSync(statePath, JSON.stringify(liveState) + "\n")
    const targetWt = claimCommitSubmit("target", { "target.txt": "t\n" }, "2026-11-02T10:06:00+00:00")
    const merged = run(targetWt, ["merge-next"], jqShimFailing("keys[]?"))
    expect(merged.status, merged.stderr).toBe(0)
    expect(merged.stderr).toContain("could not enumerate committed-only leases")
    expect(lease("target")?.status).toBe("done")
  })

  test("a failed mergeLock clear on release warns and keeps the holder evidence", () => {
    setup("false")
    const wt = claimCommitSubmit("clear-fail-release", { "landed.txt": "x\n" }, "2026-11-02T10:00:00+00:00", "landed.txt")
    const merged = run(wt, ["merge-next"], jqShimFailing(".mergeLock = null"))
    expect(merged.status).toBe(1)
    expect(merged.stderr).toContain("could not clear the merge lock")
    expect(existsSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"))).toBe(true)
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    expect(state.mergeLock?.slug).toBe("clear-fail-release")
  })

  test("a failed mergeLock clear on review release fails and keeps the holder evidence", () => {
    setup("true")
    const wt = claimCommitSubmit("review-clear-fail", { "review.txt": "x\n" }, "2026-11-02T10:00:00+00:00", "review.txt")
    const reviewed = run(wt, ["merge-next", "--review"], jqShimFailing(".mergeLock = null"))
    expect(reviewed.status, reviewed.stderr).toBe(1)
    expect(reviewed.stdout).toContain("review: merged result verified green")
    expect(reviewed.stderr).toContain("could not clear the merge lock")
    expect(existsSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"))).toBe(true)
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    expect(state.mergeLock?.slug).toBe("review-clear-fail")
    expect(lease("review-clear-fail")?.status).toBe("submitted")
  })

  test("scratch prune keeps a branch whose commit time cannot be read", () => {
    setup("true")
    // Contained in dev and older than the stale window: provably prunable when the
    // timestamp reads. With the read failing, epoch-0 folding deleted it as "ancient".
    git(dir, ["branch", "merge-check-old-1", "HEAD~0"])
    const wt = claimCommitSubmit("prune-keep", { "kept.txt": "k\n" }, "2026-11-02T10:00:00+00:00", "kept.txt")
    const merged = run(wt, ["merge-next"], failingGitShim("log -1 --format=%ct"))
    expect(merged.status, merged.stderr).toBe(0)
    expect(merged.stderr).toContain("could not read the commit time of scratch branch merge-check-old-1; keeping it")
    expect(git(dir, ["branch", "--list", "merge-check-old-1"]).trim()).toContain("merge-check-old-1")
  })

  test("scratch prune warns when the scratch branch list cannot be read", () => {
    setup("true")
    const wt = claimCommitSubmit("prune-list", { "kept.txt": "k\n" }, "2026-11-02T10:00:00+00:00", "kept.txt")
    const merged = run(wt, ["merge-next"], failingGitShim("branch --format=%(refname:short) --list merge-check-"))
    expect(merged.status, merged.stderr).toBe(0)
    expect(merged.stderr).toContain("could not list scratch branches; prune skipped")
  })
})

describe("unreadable lease field reads fail closed (coordinator-lease-field-unknowns)", () => {
  const poisonLease = (slug: string) => {
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases[slug] = "junk"
    writeFileSync(statePath, JSON.stringify(state) + "\n")
  }

  const jqShimFailingWorktreeReads = (failFromCall: number) => {
    const shimDir = join(dir, "jq-shim")
    mkdirSync(shimDir, { recursive: true })
    const counter = join(shimDir, "count")
    writeFileSync(counter, "0\n")
    const realJq = spawnSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim()
    writeFileSync(
      join(shimDir, "jq"),
      `#!/bin/sh\ncase "$*" in *"--arg f worktree"*) c=$(cat "${counter}" 2>/dev/null || echo 0); c=$((c + 1)); printf '%s' "$c" > "${counter}"; if [ "$c" -ge ${failFromCall} ]; then exit 5; fi;; esac\nexec "${realJq}" "$@"\n`,
    )
    chmodSync(join(shimDir, "jq"), 0o755)
    return { PATH: `${shimDir}:${process.env.PATH ?? ""}` }
  }

  test("merge-next refuses on an unreadable target lease record and leaves dev untouched", () => {
    setup("true")
    const wt = claimCommitSubmit("poison-target", { "poison.txt": "p\n" }, "2026-11-02T10:00:00+00:00")
    poisonLease("poison-target")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const merged = run(wt, ["merge-next", "--target", "poison-target"])
    expect(merged.status).toBe(1)
    expect(merged.stderr).toContain("could not read lease poison-target")
    expect(merged.stderr).not.toContain("no lease for")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
  })

  test("merge-next without a target refuses instead of reporting no submitted tasks over unreadable state", () => {
    setup("true")
    claimCommitSubmit("queued-poison", { "queued.txt": "q\n" }, "2026-11-02T10:00:00+00:00")
    poisonLease("queued-poison")
    const merged = run(dir, ["merge-next"])
    expect(merged.status).toBe(1)
    expect(merged.stderr).toContain("could not read submitted leases")
    expect(merged.stdout).not.toContain("no submitted tasks")
  })

  test("the worktree drift guard refuses when the recorded worktree cannot be read", () => {
    setup("true")
    const wt = claimCommitSubmit("drift-target", { "drift.txt": "d\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const merged = run(wt, ["merge-next", "--target", "drift-target"], jqShimFailingWorktreeReads(1))
    expect(merged.status).toBe(1)
    expect(merged.stderr).toContain("could not read the worktree field")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
  })

  test("post-land cleanup warns and skips worktree removal when the recorded worktree cannot be read", () => {
    setup("true")
    const wt = claimCommitSubmit("cleanup-target", { "cleanup.txt": "c\n" }, "2026-11-02T10:00:00+00:00")
    // First worktree read (drift guard) passes; the post-land cleanup read fails.
    const merged = run(wt, ["merge-next", "--target", "cleanup-target"], jqShimFailingWorktreeReads(2))
    expect(merged.status).toBe(0)
    expect(merged.stderr).toContain("could not read the worktree field of lease cleanup-target")
    expect(lease("cleanup-target")?.status).toBe("done")
    expect(existsSync(wt)).toBe(true)
  })
})

describe("unreadable merge-lock slug and holder reads fail closed (coordinator-shell-folds-remaining)", () => {
  const jqShimFailingSlugReads = () => {
    const shimDir = join(dir, "jq-shim-slug")
    mkdirSync(shimDir, { recursive: true })
    const realJq = spawnSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim()
    writeFileSync(
      join(shimDir, "jq"),
      `#!/bin/sh\ncase "$*" in *".mergeLock.slug"*) exit 5;; esac\nexec "${realJq}" "$@"\n`,
    )
    chmodSync(join(shimDir, "jq"), 0o755)
    return { PATH: `${shimDir}:${process.env.PATH ?? ""}` }
  }

  const writeHolder = (slug: string, pid: number) => {
    const holderDir = join(dir, ".goal-loop/coordinator/.merge-lock")
    mkdirSync(holderDir, { recursive: true })
    const started = new Date(Date.now() - 10_000).toISOString()
    writeFileSync(join(holderDir, "holder"), `slug=${slug} branch=wt/${slug} pid=${pid} started=${started}\n`)
  }

  test("merge-status refuses instead of reporting clear when the lock slug cannot be read", () => {
    setup("true")
    const slugRun = run(dir, ["merge-status"], jqShimFailingSlugReads())
    expect(slugRun.status).toBe(1)
    expect(slugRun.stderr).toContain("could not read the merge lock slug")
    expect(slugRun.stdout).not.toContain('"mergeInProgress":false')
  })

  test("await-merge refuses instead of returning clear when the lock slug cannot be read", () => {
    setup("true")
    const awaitRun = run(dir, ["await-merge", "--timeout", "0"], jqShimFailingSlugReads())
    expect(awaitRun.status).toBe(1)
    expect(awaitRun.stderr).toContain("could not read the merge lock slug")
    expect(awaitRun.stdout).not.toContain('"mergeInProgress":false')
  })

  test("merge-status still reports held from the holder record when the state slug cannot be read", () => {
    setup("true")
    writeHolder("holder-proof", process.pid)
    const holderRun = run(dir, ["merge-status"], jqShimFailingSlugReads())
    expect(holderRun.status, holderRun.stderr).toBe(0)
    const parsedHolder = JSON.parse(holderRun.stdout)
    expect(parsedHolder.mergeInProgress).toBe(true)
    expect(parsedHolder.holder).toBe("holder-proof")
  })

  test("merge-status refuses when the holder record is present but unreadable and no slug proves the lock", () => {
    setup("true")
    mkdirSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"), { recursive: true })
    const holderUnreadableRun = run(dir, ["merge-status"])
    expect(holderUnreadableRun.status).toBe(1)
    expect(holderUnreadableRun.stderr).toContain("could not read the merge lock holder")
    expect(holderUnreadableRun.stdout).not.toContain('"mergeInProgress":false')
  })

  test("merge-status answers stale-clear from the free flock when the holder record is unreadable but state proves the slug", () => {
    setup("true")
    mkdirSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"), { recursive: true })
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.mergeLock = { slug: "state-holder", startedAt: "2999-01-01T00:00:00Z" }
    writeFileSync(statePath, JSON.stringify(state) + "\n")
    const flockRun = run(dir, ["merge-status"])
    expect(flockRun.status, flockRun.stderr).toBe(0)
    const parsedFlock = JSON.parse(flockRun.stdout)
    expect(parsedFlock.mergeInProgress).toBe(false)
    expect(parsedFlock.recommendation).toContain("stale state-only merge lock")
  })

  test("status refuses instead of omitting the merge when the lock slug cannot be read", () => {
    setup("true")
    const statusRun = run(dir, ["status"], jqShimFailingSlugReads())
    expect(statusRun.status).toBe(1)
    expect(statusRun.stderr).toContain("could not read the merge lock slug")
    expect(statusRun.stdout).not.toContain("submitted:")
  })

  test("status --json refuses instead of annotating leases when the lock slug cannot be read", () => {
    setup("true")
    const statusJsonRun = run(dir, ["status", "--json"], jqShimFailingSlugReads())
    expect(statusJsonRun.status).toBe(1)
    expect(statusJsonRun.stderr).toContain("could not read the merge lock slug")
    expect(statusJsonRun.stdout).not.toContain('"summary"')
  })

  test("peers refuses instead of reporting no merge when the lock slug cannot be read", () => {
    setup("true")
    const peersEnv = {
      ...jqShimFailingSlugReads(),
      XDG_STATE_HOME: join(dir, "xdg"),
      HOME: join(dir, "home"),
    }
    const peersRun = run(dir, ["peers", "--json"], peersEnv)
    expect(peersRun.status).toBe(1)
    expect(peersRun.stderr).toContain("could not read the merge lock slug")
    expect(peersRun.stdout).not.toContain('"mergeInProgress"')
  })

  test("doctor fails the merge-lock check instead of reporting it clear when the lock slug cannot be read", () => {
    setup("true")
    const doctorRun = run(dir, ["doctor", "--json", "--quick"], jqShimFailingSlugReads())
    expect(doctorRun.status).toBe(1)
    const doctorParsed = JSON.parse(doctorRun.stdout)
    const lockCheck = doctorParsed.checks.find((check: { name: string }) => check.name === "merge-lock-unreadable")
    expect(lockCheck?.level).toBe("fail")
    expect(doctorParsed.checks.some((check: { name: string }) => check.name === "merge-lock-clear")).toBe(false)
  })

  test("merge-next lands with a warning, not definitive ok lines, when the touched-file list cannot be read", () => {
    setup("true")
    const wtTouched = claimCommitSubmit("touched-target", { "touched.txt": "t\n" }, "2026-11-02T10:00:00+00:00")
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()
    const gitShimDir = join(dir, "git-shim-touched")
    mkdirSync(gitShimDir, { recursive: true })
    writeFileSync(
      join(gitShimDir, "git"),
      `#!/bin/sh\ncase "$*" in *"diff --name-only dev..."*) exit 128;; esac\nexec "${realGit}" "$@"\n`,
    )
    chmodSync(join(gitShimDir, "git"), 0o755)
    const touchedEnv = { PATH: `${gitShimDir}:${process.env.PATH ?? ""}` }
    const touchedRun = run(wtTouched, ["merge-next", "--target", "touched-target"], touchedEnv)
    expect(touchedRun.status, touchedRun.stderr).toBe(0)
    expect(touchedRun.stderr).toContain("could not list the files this merge touches")
    expect(touchedRun.stdout).not.toContain("no non-done lease overlaps this merge")
    expect(touchedRun.stdout).not.toContain("no shared-module semantic risk with active leases")
    expect(lease("touched-target")?.status).toBe("done")
  })

  test("merge-next lands with a warning, not definitive ok lines, when a peer's claimed paths cannot be read", () => {
    setup("true")
    const wtPeerTarget = claimCommitSubmit("peer-target", { "peer.txt": "t\n" }, "2026-11-02T10:00:00+00:00")
    // peer-target claimed "." so peer.txt overlaps it; --force keeps the overlapping peer this test needs
    expect(run(dir, ["claim", "peer-other", "--agent", "other", "--paths", "peer.txt", "--force"]).status).toBe(0)
    const shimDir = join(dir, "jq-shim-paths")
    mkdirSync(shimDir, { recursive: true })
    const realJq = spawnSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim()
    writeFileSync(
      join(shimDir, "jq"),
      `#!/bin/sh\ncase "$*" in *".paths //"*) exit 5;; esac\nexec "${realJq}" "$@"\n`,
    )
    chmodSync(join(shimDir, "jq"), 0o755)
    const peerPathsEnv = { PATH: `${shimDir}:${process.env.PATH ?? ""}` }
    const peerPathsRun = run(wtPeerTarget, ["merge-next", "--target", "peer-target"], peerPathsEnv)
    expect(peerPathsRun.status, peerPathsRun.stderr).toBe(0)
    expect(peerPathsRun.stderr).toContain("could not read the claimed paths of lease peer-other")
    expect(peerPathsRun.stdout).not.toContain("no non-done lease overlaps this merge")
    expect(peerPathsRun.stdout).not.toContain("no shared-module semantic risk with active leases")
    expect(lease("peer-target")?.status).toBe("done")
  })
})

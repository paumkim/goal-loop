import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { branchExists, coordinatorRoot, currentBranch, detectCoordinator, findRepository, headSha, headShaState, resolveCommitPolicy, resolveProjectRoot } from "../../src/core/coordinator/git.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-git-"))
  scratchDirs.push(dir)
  return dir
}

/**
 * A self-referential symlink: stat/read fail with ELOOP (never ENOENT) on any uid, unlike
 * chmod fixtures which root bypasses. `existsSync` reads it as absent — the exact
 * misclassification these tests pin: unknown presence is not proved absence.
 */
function loopSymlink(path: string): void {
  symlinkSync(path, path)
}

/** A repository with the given branches and a HEAD pointing at `head`. */
function repo(branches: string[], head: string): string {
  const dir = scratch()
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  for (const branch of branches) writeFileSync(join(git, "refs", "heads", branch), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), `ref: refs/heads/${head}\n`)
  return dir
}

describe("findRepository", () => {
  test("finds the repository from a nested directory", () => {
    const root = repo(["dev"], "dev")
    const nested = join(root, "packages", "app")
    mkdirSync(nested, { recursive: true })
    expect(findRepository(nested)?.root).toBe(root)
  })
  test("no repository outside one", () => {
    expect(findRepository(scratch())).toBeUndefined()
  })
  test("a worktree pointer file resolves to the real git directory", () => {
    const root = scratch()
    const real = join(root, "real-git")
    mkdirSync(join(real, "refs", "heads"), { recursive: true })
    writeFileSync(join(real, "refs", "heads", "dev"), "0".repeat(40))
    writeFileSync(join(real, "HEAD"), "ref: refs/heads/dev\n")
    const worktree = join(root, "worktree")
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, ".git"), `gitdir: ${real}\n`)
    expect(findRepository(worktree)?.gitDir).toBe(real)
  })
  test("a presence-unknown .git anchors at its own directory instead of walking to the parent repository", () => {
    const parent = repo(["main"], "main")
    const child = join(parent, "sub")
    mkdirSync(child, { recursive: true })
    loopSymlink(join(child, ".git"))
    // Anchoring in the parent would make scaffold/learning writers land in the wrong repository.
    expect(findRepository(child)?.root).toBe(child)
  })
  test("a .git file with garbage contents anchors at its own directory instead of walking to the parent repository", () => {
    const parent = repo(["main"], "main")
    const child = join(parent, "sub")
    mkdirSync(child, { recursive: true })
    // Readable contents with no gitdir pointer (torn write) prove no target: the answer is
    // unknown, not a proved absence that lets the walk continue into the parent repository.
    writeFileSync(join(child, ".git"), "not a gitdir pointer\n")
    expect(findRepository(child)?.root).toBe(child)
  })
})

describe("coordinatorRoot", () => {
  test("an ordinary checkout resolves to itself", () => {
    const root = repo(["dev"], "dev")
    expect(coordinatorRoot(findRepository(root)!)).toBe(root)
  })
  test("a linked worktree resolves to the main checkout that owns coordinator state", () => {
    const root = repo(["dev"], "dev")
    const worktree = join(root, "worktree", "wt-lease")
    mkdirSync(worktree, { recursive: true })
    const gitDir = join(root, ".git", "worktrees", "lease")
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, "commondir"), "../..\n")
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`)
    const found = findRepository(worktree)
    // The naive root is the worktree — the exact mistake that stranded a parked merge-turn wake.
    expect(found?.root).toBe(worktree)
    expect(coordinatorRoot(found!)).toBe(root)
  })
  test("a presence-unknown main .git still resolves a linked worktree to the main checkout", () => {
    const main = scratch()
    loopSymlink(join(main, ".git"))
    const gitDir = join(scratch(), "worktrees", "lease")
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, "commondir"), `${join(main, ".git")}\n`)
    // existsSync(main/.git) is false for a loop; falling back reads the worktree's committed
    // snapshot and a parked worker is never woken for its merge turn.
    expect(coordinatorRoot({ root: join(main, "worktree"), gitDir })).toBe(main)
  })
  test("a looped commondir in a worktrees/<name> gitdir still resolves to the main checkout", () => {
    const root = repo(["dev"], "dev")
    const gitDir = join(root, ".git", "worktrees", "lease")
    mkdirSync(gitDir, { recursive: true })
    loopSymlink(join(gitDir, "commondir"))
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/dev\n")
    // Reading commondir fails with ELOOP; falling back to the worktree root anchors
    // coordinator state in the worktree's committed snapshot instead of the main checkout.
    // The linked-worktree layout (<main>/.git/worktrees/<name>) derives the common dir.
    expect(coordinatorRoot({ root: join(root, "worktree"), gitDir })).toBe(root)
    expect(branchExists(gitDir, "dev")).toBe(true)
    expect(headSha(gitDir)).toBe("0".repeat(40))
  })
  test("a looped commondir outside the worktrees layout does not invent a main checkout", () => {
    const root = scratch()
    const gitDir = join(scratch(), "custom-git")
    mkdirSync(gitDir, { recursive: true })
    loopSymlink(join(gitDir, "commondir"))
    expect(coordinatorRoot({ root, gitDir })).toBe(root)
  })
  test("an empty commondir in a worktrees/<name> gitdir still resolves to the main checkout", () => {
    const root = repo(["dev"], "dev")
    const gitDir = join(root, ".git", "worktrees", "lease")
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, "commondir"), "")
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/dev\n")
    // An empty commondir reads fine but proves no common dir; in the linked-worktree layout
    // the shape alone still derives it, exactly as the unreadable (ELOOP) case above does.
    expect(coordinatorRoot({ root: join(root, "worktree"), gitDir })).toBe(root)
    expect(branchExists(gitDir, "dev")).toBe(true)
    expect(headSha(gitDir)).toBe("0".repeat(40))
  })
  test("an empty commondir outside the worktrees layout does not invent a main checkout", () => {
    const root = scratch()
    const gitDir = join(scratch(), "custom-git")
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, "commondir"), "")
    expect(coordinatorRoot({ root, gitDir })).toBe(root)
  })
  test("a pointer without a commondir falls back to the repository root", () => {
    const root = scratch()
    const real = join(root, "elsewhere", "git")
    mkdirSync(real, { recursive: true })
    const worktree = join(root, "worktree")
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, ".git"), `gitdir: ${real}\n`)
    expect(coordinatorRoot(findRepository(worktree)!)).toBe(worktree)
  })
})

describe("resolveProjectRoot", () => {
  test("a subfolder resolves to the repository root, never the subfolder", () => {
    const root = repo(["dev"], "dev")
    const docs = join(root, "docs")
    mkdirSync(docs, { recursive: true })
    const deep = join(docs, "guides")
    mkdirSync(deep, { recursive: true })
    expect(resolveProjectRoot(docs)).toBe(root)
    expect(resolveProjectRoot(deep)).toBe(root)
  })
  test("the repository root resolves to itself", () => {
    const root = repo(["dev"], "dev")
    expect(resolveProjectRoot(root)).toBe(root)
  })
  test("a directory outside any repository resolves to itself", () => {
    const plain = scratch()
    expect(resolveProjectRoot(plain)).toBe(plain)
  })
  test("a Windows-style fixture path on POSIX never anchors at this checkout", () => {
    // resolve("C:/work/project") is relative to cwd on POSIX, so walking up from it finds this
    // repo's .git. Every repo-scoped writer would then drop artifacts here instead of nowhere.
    for (const fake of ["C:/work/project", "D:\\work\\project"]) {
      expect(resolveProjectRoot(fake)).toBe(fake)
      expect(resolveProjectRoot(fake)).not.toBe(process.cwd())
    }
  })
})

describe("currentBranch", () => {
  test("reads the branch HEAD points at", () => {
    expect(currentBranch(join(repo(["main"], "main"), ".git"))).toBe("main")
  })
  test("undefined when HEAD is detached", () => {
    const root = repo(["main"], "main")
    writeFileSync(join(root, ".git", "HEAD"), "0".repeat(40) + "\n")
    expect(currentBranch(join(root, ".git"))).toBeUndefined()
  })
  test("undefined when HEAD is unreadable, same public answer as detached", () => {
    const root = repo(["main"], "main")
    rmSync(join(root, ".git", "HEAD"))
    loopSymlink(join(root, ".git", "HEAD"))
    expect(currentBranch(join(root, ".git"))).toBeUndefined()
  })
})

describe("branchExists", () => {
  test("finds a loose branch", () => {
    expect(branchExists(join(repo(["dev"], "dev"), ".git"), "dev")).toBe(true)
    expect(branchExists(join(repo(["dev"], "dev"), ".git"), "main")).toBe(false)
  })
  test("finds a packed branch", () => {
    const root = repo([], "main")
    writeFileSync(join(root, ".git", "packed-refs"), `${"0".repeat(40)} refs/heads/dev\n`)
    expect(branchExists(join(root, ".git"), "dev")).toBe(true)
  })
  test("a nested branch does not make its parent directory look like a branch", () => {
    // Git stores refs/heads/a/b as a directory `a`, which existsSync would mistake for branch `a`.
    const root = repo([], "main")
    mkdirSync(join(root, ".git", "refs", "heads", "a"), { recursive: true })
    writeFileSync(join(root, ".git", "refs", "heads", "a", "b"), `${"0".repeat(40)}\n`)
    expect(branchExists(join(root, ".git"), "a/b")).toBe(true)
    expect(branchExists(join(root, ".git"), "a")).toBe(false)
  })
  test("a presence-unknown loose ref counts as existing, so no caller re-creates it", () => {
    const root = repo([], "main")
    loopSymlink(join(root, ".git", "refs", "heads", "dev"))
    // Reporting absent here made ensureGitBranch re-create the branch: its `wx` write then
    // threw EEXIST into the startup catch and aborted the rest of the scaffold pass.
    expect(branchExists(join(root, ".git"), "dev")).toBe(true)
  })
  test("a readable empty packed-refs proves no branch there, unlike an unstatable one", () => {
    const root = repo([], "main")
    writeFileSync(join(root, ".git", "packed-refs"), "")
    expect(branchExists(join(root, ".git"), "dev")).toBe(false)
  })
  test("a presence-unknown packed-refs counts as possibly holding the branch", () => {
    const root = repo([], "main")
    loopSymlink(join(root, ".git", "packed-refs"))
    expect(branchExists(join(root, ".git"), "dev")).toBe(true)
  })
})

describe("resolveCommitPolicy", () => {
  test("the rule applies inside a repository that has the branch", () => {
    const root = repo(["dev", "main"], "main")
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev" }, root)
    expect(policy.required).toBe(true)
    expect(policy.branch).toBe("dev")
  })
  test("the rule is off outside a repository", () => {
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev" }, scratch())
    expect(policy.required).toBe(false)
    expect(policy.reason).toBe("not a git repository")
  })
  test("the rule is off when it is turned off", () => {
    const root = repo(["dev"], "dev")
    const policy = resolveCommitPolicy({ enabled: false, branch: "dev" }, root)
    expect(policy.required).toBe(false)
    expect(policy.reason).toBe("disabled by configuration")
  })
  test("a branch the repository does not have falls back to the checked out one", () => {
    const root = repo(["main"], "main")
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev" }, root)
    expect(policy.required).toBe(true)
    expect(policy.branch).toBe("main")
  })
  test("an unreadable HEAD with an absent requested branch switches the rule off instead of naming it", () => {
    const root = repo(["main"], "main")
    rmSync(join(root, ".git", "HEAD"))
    loopSymlink(join(root, ".git", "HEAD"))
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev" }, root)
    expect(policy.required).toBe(false)
    expect(policy.branch).toBe("dev")
    expect(policy.reason).toContain("HEAD could not be read")
  })
  test("an empty HEAD with an absent requested branch switches the rule off instead of naming it", () => {
    const root = repo(["main"], "main")
    // Readable but empty HEAD contents prove neither a branch nor a detached sha: unknown,
    // not the proved detachment the fallback below keys on.
    writeFileSync(join(root, ".git", "HEAD"), "")
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev" }, root)
    expect(policy.required).toBe(false)
    expect(policy.branch).toBe("dev")
    expect(policy.reason).toContain("HEAD could not be read")
  })
  test("a detached HEAD keeps the existing fallback (proved state, not unreadable)", () => {
    const root = repo(["main"], "main")
    writeFileSync(join(root, ".git", "HEAD"), "0".repeat(40) + "\n")
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev" }, root)
    expect(policy.required).toBe(true)
    expect(policy.branch).toBe("dev")
    expect(policy.reason).toBe("repository found")
  })
  test("a coordinator repo with an unreadable HEAD and no proved target switches the rule off instead of naming the absent requested branch", () => {
    const root = repo(["main"], "main")
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    // Detection holds on the markers; the config names no devBranch, so the target would
    // fall through branchExists (absent) and currentBranch (unreadable reads the same as
    // detached there) to the requested branch this repository proved it does not have.
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"worktreeDir":"worktree"}')
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    rmSync(join(root, ".git", "HEAD"))
    loopSymlink(join(root, ".git", "HEAD"))
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: "auto" }, root)
    expect(policy.required).toBe(false)
    expect(policy.branch).toBe("dev")
    expect(policy.reason).toContain("HEAD could not be read")
  })

  test("a coordinator repo whose config names the dev branch keeps coordinator mode even when HEAD is unreadable", () => {
    const root = repo(["main"], "main")
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    // The config proves the merge target on its own; HEAD is never consulted for it.
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"integration","worktreeDir":"worktree"}')
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    rmSync(join(root, ".git", "HEAD"))
    loopSymlink(join(root, ".git", "HEAD"))
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: "auto" }, root)
    expect(policy.required).toBe(true)
    expect(policy.mode).toBe("coordinator")
    expect(policy.branch).toBe("integration")
  })

  test("forced coordinator mode with an unreadable HEAD and an absent requested branch switches the rule off", () => {
    const root = repo(["main"], "main")
    rmSync(join(root, ".git", "HEAD"))
    loopSymlink(join(root, ".git", "HEAD"))
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: true }, root)
    expect(policy.required).toBe(false)
    expect(policy.branch).toBe("dev")
    expect(policy.reason).toContain("HEAD could not be read")
  })

  test("a coordinator repo resolves to coordinator mode on auto", () => {
    const root = repo(["dev", "main"], "dev")
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}')
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    mkdirSync(join(root, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(root, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: "auto" }, root)
    expect(policy.required).toBe(true)
    expect(policy.mode).toBe("coordinator")
    expect(policy.branch).toBe("dev")
    expect(policy.coordinatorBin?.endsWith("packages/coordinator/bin/coordinator")).toBe(true)
    expect(policy.coordinatorBin).toBe(join(root, "packages/coordinator/bin/coordinator"))
    expect(policy.worktreeDir).toBe("worktree")
  })
  test("a coordinator repo with no commit stays in solo direct mode until the first commit", () => {
    const root = repo([], "main")
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}')
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    // No commit means `coordinator claim` has no base for wt/<slug>: the normal commit rule applies.
    const policy = resolveCommitPolicy({ enabled: true, branch: "main", coordinator: "auto" }, root)
    expect(policy.mode).toBe("direct")
    expect(policy.required).toBe(true)
    expect(policy.branch).toBe("main")
    expect(policy.reason).toContain("no commits yet")
    // Forced coordinator mode has the same empty base and must not bypass the guard.
    expect(resolveCommitPolicy({ enabled: true, branch: "main", coordinator: true }, root).mode).toBe("direct")
  })
  test("a malformed loose ref does not trigger the no-commit direct fallback", () => {
    const root = repo([], "main")
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"main","worktreeDir":"worktree"}')
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    writeFileSync(join(root, ".git", "refs", "heads", "main"), "torn\n")
    const policy = resolveCommitPolicy({ enabled: true, branch: "main", coordinator: "auto" }, root)
    expect(policy.mode).toBe("coordinator")
    expect(policy.reason).not.toContain("no commits yet")
  })
  test("a linked worktree reads the coordinator policy from the main checkout", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktrees"}')
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    const worktree = join(root, "worktree", "wt-lease")
    const gitDir = join(root, ".git", "worktrees", "lease")
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, "commondir"), "../..\n")
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`)
    // Only the main checkout has coordinator state; anchoring at the worktree loses devBranch/worktreeDir.
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: "auto" }, worktree)
    expect(policy.required).toBe(true)
    expect(policy.mode).toBe("coordinator")
    expect(policy.branch).toBe("dev")
    expect(policy.worktreeDir).toBe("worktrees")
  })
  test("detectCoordinator needs two markers", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev"}')
    expect(detectCoordinator(root)).toBeUndefined()
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    expect(detectCoordinator(root)?.devBranch).toBe("dev")
    expect(dirname(root)).not.toBe(root)
  })
  test("presence-unknown coordinator markers still detect a coordinator repo, traced via onError", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    loopSymlink(join(root, ".goal-loop/coordinator/config.json"))
    loopSymlink(join(root, ".goal-loop/coordinator/state.json"))
    const errors: unknown[] = []
    const detected = detectCoordinator(root, undefined, (error) => errors.push(error))
    // existsSync reads both looped markers as absent and downgraded the repo to direct-commit
    // mode, bypassing the wt/submit flow the markers prove this repo uses.
    expect(detected?.worktreeDir).toBe("worktree")
    expect(errors).toHaveLength(1)
  })
  test("a malformed coordinator config is traced via onError and detection falls back to defaults", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), "{ not json")
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    const errors: unknown[] = []
    const detected = detectCoordinator(root, undefined, (error) => errors.push(error))
    // Detection still holds on the markers alone, but the unreadable devBranch/worktreeDir
    // must not pass as defaults with no trace: a custom branch or worktree dir would be lost silently.
    expect(detected?.worktreeDir).toBe("worktree")
    expect(detected?.devBranch).toBeUndefined()
    expect(errors).toHaveLength(1)
    // A throwing error hook is fenced off: detection still holds.
    expect(detectCoordinator(root, undefined, () => { throw new Error("hook boom") })?.worktreeDir).toBe("worktree")
  })
  test("a coordinator config with a non-object root is traced via onError and detection falls back to defaults", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    // Parseable JSON that is not a config object (array/scalar/null) previously read its
    // devBranch/worktreeDir as absent and took the defaults with no trace at all.
    for (const raw of ['["dev"]', '"dev"', "42", "null"]) {
      writeFileSync(join(root, ".goal-loop/coordinator/config.json"), raw)
      const errors: unknown[] = []
      const detected = detectCoordinator(root, undefined, (error) => errors.push(error))
      expect(detected?.worktreeDir).toBe("worktree")
      expect(detected?.devBranch).toBeUndefined()
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain("coordinator config has invalid shape")
    }
    // A throwing hook is fenced off for the shape branch too: detection still holds.
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '["dev"]')
    expect(detectCoordinator(root, undefined, () => { throw new Error("hook boom") })?.worktreeDir).toBe("worktree")
  })
  test("wrong-shaped devBranch/worktreeDir fields are traced once and keep defaults while a valid sibling applies", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    // `devBranch: 42` previously read as unset and silently took the default branch.
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":42,"worktreeDir":"wt-fields"}')
    const errors: unknown[] = []
    const detected = detectCoordinator(root, undefined, (error) => errors.push(error))
    expect(detected?.devBranch).toBeUndefined()
    expect(detected?.worktreeDir).toBe("wt-fields")
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain("coordinator config has invalid shape")
    expect(String(errors[0])).toContain("devBranch")
    // Both fields invalid (blank string, null): one report naming both, both defaults kept.
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"  ","worktreeDir":null}')
    const both = detectCoordinator(root, undefined, (error) => errors.push(error))
    expect(both?.devBranch).toBeUndefined()
    expect(both?.worktreeDir).toBe("worktree")
    expect(errors).toHaveLength(2)
    expect(String(errors[1])).toContain("devBranch, worktreeDir")
    // Absent fields stay silent; a throwing hook is fenced off for the field branch too.
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"worktreeDir":"wt"}')
    expect(detectCoordinator(root, undefined, (error) => errors.push(error))?.worktreeDir).toBe("wt")
    expect(errors).toHaveLength(2)
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":42}')
    expect(detectCoordinator(root, undefined, () => { throw new Error("hook boom") })?.worktreeDir).toBe("worktree")
  })
  test("an unreadable coordinator config is traced via onError", () => {
    const root = repo(["dev"], "dev")
    // A directory where the config file should be: the read fails with EISDIR even where root ignores modes.
    mkdirSync(join(root, ".goal-loop/coordinator/config.json"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    const errors: unknown[] = []
    const detected = detectCoordinator(root, undefined, (error) => errors.push(error))
    expect(detected?.worktreeDir).toBe("worktree")
    expect(errors).toHaveLength(1)
  })
  test("a missing coordinator config stays silent when detection comes from state plus a plugin bin", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    const pluginBin = join(scratch(), "coordinator")
    writeFileSync(pluginBin, "#!/bin/sh\n")
    const errors: unknown[] = []
    const detected = detectCoordinator(root, pluginBin, (error) => errors.push(error))
    // Missing is the ordinary marker-only case (ENOENT): defaults apply, nothing is traced.
    expect(detected?.worktreeDir).toBe("worktree")
    expect(errors).toEqual([])
  })
  test("resolveCommitPolicy traces an unreadable coordinator config via onError", () => {
    const root = repo(["dev"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), "{ not json")
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    const errors: unknown[] = []
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: "auto" }, root, undefined, (error) => errors.push(error))
    expect(policy.mode).toBe("coordinator")
    expect(policy.worktreeDir).toBe("worktree")
    expect(errors).toHaveLength(1)
  })
  test("a presence-unknown .git does not silently switch the commit rule off or retarget it at the parent repo", () => {
    const parent = repo(["main"], "main")
    const child = join(parent, "sub")
    mkdirSync(child, { recursive: true })
    loopSymlink(join(child, ".git"))
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: "auto" }, child)
    // Walking to the parent retargeted at its `main`; treating the loop as no-repo switched
    // the rule off entirely. Unknown presence keeps this directory's own repository.
    expect(policy.required).toBe(true)
    expect(policy.branch).toBe("dev")
  })
  test("coordinator: false disables coordinator mode even with markers", () => {
    const root = repo(["dev", "main"], "dev")
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev"}')
    writeFileSync(join(root, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}')
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: false }, root)
    expect(policy.mode).toBe("direct")
    expect(policy.branch).toBe("dev")
  })
  test("coordinator: true forces coordinator mode without markers", () => {
    const root = repo(["dev"], "dev")
    const policy = resolveCommitPolicy({ enabled: true, branch: "dev", coordinator: true }, root)
    expect(policy.mode).toBe("coordinator")
    expect(policy.branch).toBe("dev")
  })
})
describe("headSha", () => {
  test("resolves attached (loose then packed), detached and missing HEADs; never throws", () => {
    // attached with a loose ref
    const loose = repo(["dev"], "dev")
    writeFileSync(join(loose, ".git", "refs", "heads", "dev"), "a".repeat(40) + "\n")
    expect(headSha(join(loose, ".git"))).toBe("a".repeat(40))
    // attached with a packed ref only
    const packed = repo([], "dev")
    writeFileSync(join(packed, ".git", "packed-refs"), "# pack-refs with: peeled fully-peeled sorted\n" + "b".repeat(40) + " refs/heads/dev\n")
    expect(headSha(join(packed, ".git"))).toBe("b".repeat(40))
    // detached HEAD
    const detached = repo(["main"], "main")
    writeFileSync(join(detached, ".git", "HEAD"), "c".repeat(40) + "\n")
    expect(headSha(join(detached, ".git"))).toBe("c".repeat(40))
    // HEAD points at a ref that exists nowhere -> undefined (never a guess)
    expect(headSha(join(repo(["other"], "missing"), ".git"))).toBeUndefined()
    // unreadable directory -> undefined, not a throw
    expect(headSha(join(scratch(), ".git"))).toBeUndefined()
  })
})

describe("headShaState", () => {
  test("a loose-ref sha is a proved sha; an unborn ref and a missing HEAD are proved none", () => {
    const loose = repo(["dev"], "dev")
    writeFileSync(join(loose, ".git", "refs", "heads", "dev"), "a".repeat(40) + "\n")
    expect(headShaState(join(loose, ".git"))).toEqual({ kind: "sha", sha: "a".repeat(40) })
    // HEAD points at a ref that exists nowhere and no packed-refs: proved empty, not unknown.
    expect(headShaState(join(repo(["other"], "missing"), ".git"))).toEqual({ kind: "none" })
    // No HEAD file at all: proved absent, same none answer.
    const bare = scratch()
    mkdirSync(join(bare, ".git"), { recursive: true })
    expect(headShaState(join(bare, ".git"))).toEqual({ kind: "none" })
  })

  test("an unreadable HEAD (ELOOP) is unknown, never proved none", () => {
    const root = repo(["dev"], "dev")
    rmSync(join(root, ".git", "HEAD"))
    loopSymlink(join(root, ".git", "HEAD"))
    expect(headShaState(join(root, ".git"))).toEqual({ kind: "unknown" })
    expect(headSha(join(root, ".git"))).toBeUndefined()
  })

  test("an unreadable loose ref is unknown unless packed-refs proves the sha", () => {
    const looped = repo([], "dev")
    loopSymlink(join(looped, ".git", "refs", "heads", "dev"))
    expect(headShaState(join(looped, ".git"))).toEqual({ kind: "unknown" })
    const packed = repo([], "dev")
    loopSymlink(join(packed, ".git", "refs", "heads", "dev"))
    writeFileSync(join(packed, ".git", "packed-refs"), "b".repeat(40) + " refs/heads/dev\n")
    expect(headShaState(join(packed, ".git"))).toEqual({ kind: "sha", sha: "b".repeat(40) })
  })

  test("a readable malformed loose ref is unknown unless packed-refs proves the sha", () => {
    const malformed = repo([], "dev")
    writeFileSync(join(malformed, ".git", "refs", "heads", "dev"), "not a sha\n")
    expect(headShaState(join(malformed, ".git"))).toEqual({ kind: "unknown" })

    const empty = repo([], "dev")
    writeFileSync(join(empty, ".git", "refs", "heads", "dev"), "")
    expect(headShaState(join(empty, ".git"))).toEqual({ kind: "unknown" })

    const packed = repo([], "dev")
    writeFileSync(join(packed, ".git", "refs", "heads", "dev"), "torn\n")
    writeFileSync(join(packed, ".git", "packed-refs"), "b".repeat(40) + " refs/heads/dev\n")
    expect(headShaState(join(packed, ".git"))).toEqual({ kind: "sha", sha: "b".repeat(40) })
  })

  test("an unreadable packed-refs is unknown, never proved none", () => {
    const root = repo([], "dev")
    loopSymlink(join(root, ".git", "packed-refs"))
    expect(headShaState(join(root, ".git"))).toEqual({ kind: "unknown" })
  })
})

describe("headSha regression: sha256 repositories", () => {
  test("resolves an attached HEAD through a packed-refs file with 64-hex (sha256) shas", () => {
    const packed = repo([], "dev")
    writeFileSync(join(packed, ".git", "packed-refs"), "# pack-refs with: peeled fully-peeled sorted\n" + "d".repeat(64) + " refs/heads/dev\n")
    expect(headSha(join(packed, ".git"))).toBe("d".repeat(64))
  })
})

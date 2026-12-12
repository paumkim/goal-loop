import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensureInitialCommit, ensureWorkspaceRepository, NO_GIT_INIT_ENV } from "../../src/core/foundation/workspace-init.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-workspace-init-"))
  scratchDirs.push(dir)
  return dir
}

function git(root: string, ...args: string[]): { status: number | null; stdout: string } {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" })
  return { status: result.status, stdout: result.stdout ?? "" }
}

function commitCount(root: string): number {
  return Number(git(root, "rev-list", "--count", "HEAD").stdout.trim() || 0)
}

/** Hide any global/system git identity for the duration of `fn`, restoring the environment after. */
function withoutGlobalIdentity(fn: () => void): void {
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM }
  process.env.GIT_CONFIG_GLOBAL = "/dev/null"
  process.env.GIT_CONFIG_SYSTEM = "/dev/null"
  try {
    fn()
  } finally {
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = saved.global
    if (saved.system === undefined) delete process.env.GIT_CONFIG_SYSTEM
    else process.env.GIT_CONFIG_SYSTEM = saved.system
  }
}

describe("ensureWorkspaceRepository", () => {
  test("initializes a repository in a plain folder", () => {
    const root = scratch()
    const result = ensureWorkspaceRepository(root)
    expect(result.status).toBe("initialized")
    expect(result.notes.join(" ")).toContain("initialized repository")
    expect(git(root, "rev-parse", "--git-dir").status).toBe(0)
  })
  test("leaves an existing repository alone", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    const result = ensureWorkspaceRepository(root)
    expect(result.status).toBe("existing")
    expect(result.notes).toEqual([])
  })
  test("never nests a repository inside an enclosing one", () => {
    const parent = scratch()
    mkdirSync(join(parent, ".git"), { recursive: true })
    const child = join(parent, "project")
    mkdirSync(child, { recursive: true })
    expect(ensureWorkspaceRepository(child).status).toBe("existing")
    expect(existsSync(join(child, ".git"))).toBe(false)
  })
  test(`${NO_GIT_INIT_ENV} opts out`, () => {
    const root = scratch()
    const result = ensureWorkspaceRepository(root, { [NO_GIT_INIT_ENV]: "1" })
    expect(result.status).toBe("skipped")
    expect(result.notes.join(" ")).toContain(NO_GIT_INIT_ENV)
    expect(existsSync(join(root, ".git"))).toBe(false)
  })
  test("a garbage opt-out value does not opt out", () => {
    const root = scratch()
    expect(ensureWorkspaceRepository(root, { [NO_GIT_INIT_ENV]: "maybe" }).status).toBe("initialized")
  })
})

describe("ensureInitialCommit", () => {
  test("commits the working tree once and returns the same sha afterwards", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    writeFileSync(join(root, "README.md"), "hello\n")
    const first = ensureInitialCommit(root)
    expect(first.sha).toBeDefined()
    expect(first.notes.join(" ")).toContain("initial commit")
    expect(commitCount(root)).toBe(1)
    const second = ensureInitialCommit(root)
    expect(second.sha).toBe(first.sha)
    expect(second.notes).toEqual([])
    expect(commitCount(root)).toBe(1)
  })
  test("stages everything except node_modules", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    mkdirSync(join(root, "node_modules", "dep"), { recursive: true })
    writeFileSync(join(root, "node_modules", "dep", "index.js"), "x\n")
    writeFileSync(join(root, "app.ts"), "export {}\n")
    ensureInitialCommit(root)
    const tracked = git(root, "ls-files").stdout
    expect(tracked).toContain("app.ts")
    expect(tracked).not.toContain("node_modules")
  })
  test("an empty folder still gets a commit so dev and worktrees have a base", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    expect(ensureInitialCommit(root).sha).toBeDefined()
    expect(commitCount(root)).toBe(1)
  })
  test("falls back to a neutral identity only when none is configured", () => {
    withoutGlobalIdentity(() => {
      const root = scratch()
      git(root, "init", "--quiet")
      writeFileSync(join(root, "a.txt"), "a\n")
      expect(ensureInitialCommit(root).sha).toBeDefined()
      expect(git(root, "log", "-1", "--format=%an <%ae>").stdout.trim()).toBe("goal-loop <goal-loop@localhost>")
    })
  })
  test("keeps the configured identity when one exists", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    git(root, "config", "user.name", "Real Person")
    git(root, "config", "user.email", "real@example.com")
    writeFileSync(join(root, "a.txt"), "a\n")
    ensureInitialCommit(root)
    expect(git(root, "log", "-1", "--format=%an <%ae>").stdout.trim()).toBe("Real Person <real@example.com>")
  })
  test("outside a repository nothing is created", () => {
    const root = scratch()
    const result = ensureInitialCommit(root)
    expect(result.sha).toBeUndefined()
    expect(result.notes).toEqual([])
    expect(existsSync(join(root, ".git"))).toBe(false)
  })
})

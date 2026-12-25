import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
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

/** Absolute path of the real git, so a PATH shim can delegate every command it does not intercept. */
function realGitPath(): string {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    const candidate = join(dir, "git")
    if (dir && existsSync(candidate)) return candidate
  }
  throw new Error("git is not on PATH")
}

/** Run `fn` with `dir` as the whole PATH, restoring it after (a missing entry is deleted, never the string "undefined"). */
function withPath(dir: string, fn: () => void): void {
  const saved = process.env.PATH
  process.env.PATH = dir
  try {
    fn()
  } finally {
    if (saved === undefined) delete process.env.PATH
    else process.env.PATH = saved
  }
}

/**
 * Run `fn` with a `git` shim first on PATH. `body` is sh code; the shim ends by delegating to the
 * real git, so a test can fail exactly one subcommand and leave the rest of a repository real.
 */
function withGitShim(body: string, fn: () => void): void {
  const bin = join(scratch(), "bin")
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, "git"), `#!/bin/sh\n${body}\nexec ${JSON.stringify(realGitPath())} "$@"\n`)
  chmodSync(join(bin, "git"), 0o755)
  withPath(`${bin}:${process.env.PATH ?? ""}`, fn)
}

describe("ensureWorkspaceRepository", () => {
  test("initializes a repository in a plain folder", () => {
    const root = scratch()
    const result = ensureWorkspaceRepository(root)
    expect(result.kind).toBe("initialized")
    expect(result.notes.join(" ")).toContain("initialized repository")
    expect(git(root, "rev-parse", "--git-dir").status).toBe(0)
  })
  test("leaves an existing repository alone", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    const result = ensureWorkspaceRepository(root)
    expect(result.kind).toBe("local-repository")
    expect(result.notes).toEqual([])
  })
  test("never nests a repository inside an enclosing one", () => {
    const parent = scratch()
    mkdirSync(join(parent, ".git"), { recursive: true })
    const child = join(parent, "project")
    mkdirSync(child, { recursive: true })
    expect(ensureWorkspaceRepository(child).kind).toBe("enclosing-repository")
    expect(existsSync(join(child, ".git"))).toBe(false)
  })
  test(`${NO_GIT_INIT_ENV} opts out`, () => {
    const root = scratch()
    const result = ensureWorkspaceRepository(root, { [NO_GIT_INIT_ENV]: "1" })
    expect(result.kind).toBe("skipped")
    expect(result.notes.join(" ")).toContain(NO_GIT_INIT_ENV)
    expect(existsSync(join(root, ".git"))).toBe(false)
  })
  test("a garbage opt-out value does not opt out", () => {
    const root = scratch()
    expect(ensureWorkspaceRepository(root, { [NO_GIT_INIT_ENV]: "maybe" }).kind).toBe("initialized")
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
  test("keeps local env files out of the initial commit while tracking examples", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    mkdirSync(join(root, "sub"), { recursive: true })
    writeFileSync(join(root, ".env"), "secret\n")
    writeFileSync(join(root, ".env.local"), "secret\n")
    writeFileSync(join(root, ".env.example"), "PUBLIC=example\n")
    writeFileSync(join(root, "sub", ".env"), "secret\n")
    writeFileSync(join(root, "sub", ".env.local"), "secret\n")
    writeFileSync(join(root, "sub", ".env.example"), "PUBLIC=nested\n")
    writeFileSync(join(root, "app.ts"), "export {}\n")
    ensureInitialCommit(root)
    const tracked = git(root, "ls-files").stdout.trim().split("\n")
    expect(tracked).toContain("app.ts")
    expect(tracked).toContain(".env.example")
    expect(tracked).toContain("sub/.env.example")
    expect(tracked).not.toContain(".env")
    expect(tracked).not.toContain(".env.local")
    expect(tracked).not.toContain("sub/.env")
    expect(tracked).not.toContain("sub/.env.local")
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

describe("failure paths stay best effort", () => {
  test("a failed git init is a note, not a throw, and leaves no repository", () => {
    const root = scratch()
    withGitShim(
      `for a in "$@"; do
  if [ "$a" = "init" ]; then
    printf 'fatal: simulated init failure\\nsecond line is dropped\\n' >&2
    exit 128
  fi
done`,
      () => {
        const failed = ensureWorkspaceRepository(root)
        expect(failed.kind).toBe("failed")
        const notes = failed.notes.join(" ")
        expect(notes).toContain("could not initialize a repository")
        expect(notes).toContain("fatal: simulated init failure")
        expect(notes).not.toContain("second line is dropped")
        expect(existsSync(join(root, ".git"))).toBe(false)
      },
    )
  })
  test("a missing git binary reads as a failure and never blocks arming", () => {
    const root = scratch()
    withPath(scratch(), () => {
      const failed = ensureWorkspaceRepository(root)
      expect(failed.kind).toBe("failed")
      expect(failed.notes.join(" ")).toContain("continuing without git")
    })
  })
  test("a failed stage still commits and names the stage failure", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    git(root, "config", "user.name", "Test Person")
    git(root, "config", "user.email", "test@example.com")
    writeFileSync(join(root, "a.txt"), "a\n")
    withGitShim(
      `for a in "$@"; do
  if [ "$a" = "add" ]; then
    echo "fatal: simulated add failure" >&2
    exit 128
  fi
done`,
      () => {
        const attempted = ensureInitialCommit(root)
        expect(attempted.sha).toBeDefined()
        const notes = attempted.notes.join(" ")
        expect(notes).toContain("could not stage every file")
        expect(notes).toContain("simulated add failure")
      },
    )
    expect(git(root, "ls-files").stdout).not.toContain("a.txt")
    expect(commitCount(root)).toBe(1)
  })
  test("a failed initial commit returns no sha and keeps HEAD unborn", () => {
    const root = scratch()
    git(root, "init", "--quiet")
    writeFileSync(join(root, "a.txt"), "a\n")
    withGitShim(
      `for a in "$@"; do
  if [ "$a" = "commit" ]; then
    echo "fatal: simulated commit failure" >&2
    exit 128
  fi
done`,
      () => {
        const attempted = ensureInitialCommit(root)
        expect(attempted.sha).toBeUndefined()
        const notes = attempted.notes.join(" ")
        expect(notes).toContain("initial commit failed")
        expect(notes).toContain("simulated commit failure")
      },
    )
    expect(commitCount(root)).toBe(0)
  })
})

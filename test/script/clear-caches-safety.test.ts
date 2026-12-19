/**
 * Safety tests for script/diag/clear-caches.ts. Path sources are stubbed with a temp
 * directory, so no real Go/OpenCode cache is touched. These pin the three safety
 * properties from the backlog item: a default dry run deletes nothing, unsafe
 * toolchain-reported paths are rejected before any deletion, an explicit --apply
 * removes exactly the planned (safe) paths, and tracked dist output is preserved.
 */
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  clearCaches,
  isSafeGlobalPath,
  MIN_GLOBAL_PATH_DEPTH,
  presentOrUnknown,
  readWorktreeDir,
  trackedFilesInCheckout,
  type CacheFs,
  type CacheSource,
  type ClearCachesConfig,
} from "../../script/diag/clear-caches.ts"

type GlobalsFactory = (base: string) => readonly CacheSource[]

interface Fixture {
  readonly config: ClearCachesConfig
  readonly fs: CacheFs
  readonly removed: string[]
  readonly paths: string[]
  readonly cleanup: () => void
}

function defaultGlobals(base: string): CacheSource[] {
  return [
    { label: "Go build cache", path: join(base, "global", "go-build") },
    { label: "Go module cache", path: join(base, "global", "mod") },
  ]
}

/** Build a temp checkout plus stubbed global cache paths and an fs stub that records removals. */
function fixture(globals: GlobalsFactory = defaultGlobals, worktreeDir = "wts"): Fixture {
  const base = mkdtempSync(join(tmpdir(), "clear-caches-test-"))
  const globalPaths = globals(base)
  const repoDist = join(base, "dist")
  const wtDist = join(base, worktreeDir, "wt-one", "dist")
  mkdirSync(repoDist, { recursive: true })
  mkdirSync(wtDist, { recursive: true })
  // Only create safe globals; unsafe ones (relative/empty) must not be materialized.
  for (const { path } of globalPaths) {
    if (isSafeGlobalPath(path)) mkdirSync(path, { recursive: true })
  }

  const removed: string[] = []
  const fs: CacheFs = {
    presentOrUnknown,
    worktreeDirs: (parent) =>
      presentOrUnknown(parent)
        ? readdirSync(parent, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
        : [],
    trackedFiles: () => [],
    rmSync: (path) => {
      removed.push(path)
      rmSync(path, { recursive: true, force: true })
    },
  }
  const config: ClearCachesConfig = { repoRoot: base, worktreeDir, globalPaths }
  const paths = [...globalPaths.filter((g) => isSafeGlobalPath(g.path)).map((g) => g.path), repoDist, wtDist]
  return { config, fs, removed, paths, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

describe("clear-caches safety", () => {
  test("a dry run plans deletions but removes nothing", () => {
    const f = fixture()
    try {
      const outcome = clearCaches(f.config, f.fs, false)
      expect(outcome.apply).toBe(false)
      expect(outcome.removed).toEqual([])
      expect(f.removed).toEqual([])
      expect(outcome.plan).toHaveLength(f.paths.length)
      // Every path is still on disk after a dry run.
      for (const path of f.paths) expect(existsSync(path)).toBe(true)
    } finally {
      f.cleanup()
    }
  })

  test("unsafe global paths are rejected before any deletion", () => {
    for (const bad of ["relative/cache", "/tmp", ""]) {
      const f = fixture((base) => [
        { label: "safe global", path: join(base, "global", "cache") },
        { label: "bad global", path: bad },
      ])
      try {
        const safePath = f.config.globalPaths[0]!.path
        expect(() => clearCaches(f.config, f.fs, true)).toThrow(/unsafe global path/)
        expect(f.removed).toEqual([])
        expect(existsSync(safePath)).toBe(true)
      } finally {
        f.cleanup()
      }
    }
    expect(isSafeGlobalPath("/home/user/.cache/go-build")).toBe(true)
    expect(isSafeGlobalPath("relative/cache")).toBe(false)
    expect(isSafeGlobalPath("/tmp")).toBe(false)
    expect(isSafeGlobalPath("")).toBe(false)
    expect(MIN_GLOBAL_PATH_DEPTH).toBeGreaterThanOrEqual(2)
  })

  test("--apply removes exactly the planned safe paths using the configured worktree dir", () => {
    const f = fixture(defaultGlobals, "custom-wt")
    try {
      const outcome = clearCaches(f.config, f.fs, true)
      expect(outcome.apply).toBe(true)
      expect(outcome.removed.map((item) => item.path).sort()).toEqual([...f.paths].sort())
      expect([...f.removed].sort()).toEqual([...f.paths].sort())
      for (const path of f.paths) expect(existsSync(path)).toBe(false)
      // The configured (non-default) worktree dist was included and removed.
      expect(f.removed).toContain(join(f.config.repoRoot, "custom-wt", "wt-one", "dist"))
    } finally {
      f.cleanup()
    }
  })

  test("tracked dist output is preserved instead of becoming a persistent checkout deletion", () => {
    const f = fixture()
    try {
      const repoDist = join(f.config.repoRoot, "dist")
      const fs: CacheFs = {
        ...f.fs,
        trackedFiles: (path) => path === repoDist ? ["dist/tui.js"] : [],
      }
      const outcome = clearCaches(f.config, fs, true)
      expect(outcome.preserved.map((item) => item.path)).toEqual([repoDist])
      expect(outcome.plan.map((item) => item.path)).not.toContain(repoDist)
      expect(outcome.rebuildRoots).not.toContain(f.config.repoRoot)
      expect(f.removed).not.toContain(repoDist)
      expect(existsSync(repoDist)).toBe(true)
    } finally {
      f.cleanup()
    }
  })

  test("unknown tracking fails closed and preserves dist output", () => {
    const f = fixture()
    try {
      const fs: CacheFs = { ...f.fs, trackedFiles: () => undefined }
      const outcome = clearCaches(f.config, fs, true)
      expect(outcome.preserved).toHaveLength(2)
      expect(outcome.plan.map((item) => item.path)).not.toContain(join(f.config.repoRoot, "dist"))
      expect(f.removed.filter((path) => path.endsWith("/dist"))).toEqual([])
    } finally {
      f.cleanup()
    }
  })

  test("a staged dist deletion remains protected through HEAD", () => {
    const base = mkdtempSync(join(tmpdir(), "clear-caches-staged-"))
    try {
      const git = (args: string[]) => execFileSync("git", ["-C", base, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
        encoding: "utf8",
      })
      git(["init", "-q", "-b", "dev"])
      const dist = join(base, "dist")
      const artifact = join(dist, "tui.js")
      mkdirSync(dist, { recursive: true })
      writeFileSync(artifact, "artifact\n")
      git(["add", "-A"])
      git(["commit", "-q", "-m", "initial"])
      git(["rm", "--cached", "-q", "dist/tui.js"])
      const removed: string[] = []
      const fs: CacheFs = {
        presentOrUnknown,
        worktreeDirs: () => [],
        trackedFiles: trackedFilesInCheckout,
        rmSync: (path) => {
          removed.push(path)
          rmSync(path, { recursive: true, force: true })
        },
      }
      const outcome = clearCaches({ repoRoot: base, worktreeDir: "worktree", globalPaths: [] }, fs, true)
      expect(outcome.preserved.map((item) => item.path)).toEqual([dist])
      expect(removed).toEqual([])
      expect(existsSync(artifact)).toBe(true)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

describe("readWorktreeDir shape guards", () => {
  const roots = () => {
    const base = mkdtempSync(join(tmpdir(), "clear-caches-worktree-dir-"))
    const mainRoot = join(base, "main")
    const fallbackRoot = join(base, "fallback")
    mkdirSync(mainRoot, { recursive: true })
    mkdirSync(fallbackRoot, { recursive: true })
    return { base, mainRoot, fallbackRoot }
  }
  const writeConfig = (root: string, body: string): string => {
    const file = join(root, ".goal-loop", "coordinator", "config.json")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, body)
    return file
  }
  const withCapturedErrors = (fn: () => string): { value: string; errors: string } => {
    const original = console.error
    const lines: string[] = []
    console.error = (...args: unknown[]) => lines.push(args.map(String).join(" "))
    try {
      return { value: fn(), errors: lines.join("\n") }
    } finally {
      console.error = original
    }
  }

  test("an invalid worktreeDir warns naming the config file and falls through to the next root", () => {
    const { base, mainRoot, fallbackRoot } = roots()
    try {
      const badFile = writeConfig(mainRoot, JSON.stringify({ worktreeDir: 42 }))
      writeConfig(fallbackRoot, JSON.stringify({ worktreeDir: "  custom-wt  " }))
      const { value, errors } = withCapturedErrors(() => readWorktreeDir(mainRoot, fallbackRoot))
      expect(value).toBe("custom-wt")
      expect(errors).toContain(badFile)
      expect(errors).toContain("invalid worktreeDir")
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  test("blank and array-root configs warn and fall back to the default when no root is valid", () => {
    const { base, mainRoot, fallbackRoot } = roots()
    try {
      writeConfig(mainRoot, JSON.stringify({ worktreeDir: "   " }))
      const arrayFile = writeConfig(fallbackRoot, JSON.stringify(["worktree"]))
      const { value, errors } = withCapturedErrors(() => readWorktreeDir(mainRoot, fallbackRoot))
      expect(value).toBe("worktree")
      expect(errors).toContain("invalid worktreeDir")
      expect(errors).toContain(arrayFile)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  test("a missing worktreeDir field falls through silently; a valid value is trimmed", () => {
    const { base, mainRoot, fallbackRoot } = roots()
    try {
      writeConfig(mainRoot, JSON.stringify({ other: true }))
      writeConfig(fallbackRoot, JSON.stringify({ worktreeDir: " wts " }))
      const { value, errors } = withCapturedErrors(() => readWorktreeDir(mainRoot, fallbackRoot))
      expect(value).toBe("wts")
      expect(errors).toBe("")
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

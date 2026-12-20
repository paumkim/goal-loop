/**
 * Legacy `.term/` migration: moves the old runtime root into `.goal-loop/` without ever
 * overwriting, merges only two real directories, moves symlinks as links, and repairs the loop
 * config's recorded queue directory once the legacy root is gone.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { migrateLegacyTermDir } from "../../src/core/foundation/legacy-term-migration.ts"

/** Scratch dirs this file created, removed when the file ends. */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})

/** A throwaway project root. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-term-"))
  scratchDirs.push(dir)
  return dir
}

/** Write a file, creating its parent directories. */
function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

const read = (path: string): string => readFileSync(path, "utf8")
const sorted = (values: readonly string[]): string[] => [...values].sort()

describe("migrateLegacyTermDir", () => {
  test("no legacy root: nothing moves or repairs", () => {
    const root = scratch()
    expect(migrateLegacyTermDir(root)).toEqual({ moved: [], repaired: [] })
  })

  test("a symlinked legacy root is never followed", () => {
    const root = scratch()
    const real = scratch()
    write(join(real, "keep.txt"), "keep")
    symlinkSync(real, join(root, ".term"))
    expect(migrateLegacyTermDir(root)).toEqual({ moved: [], repaired: [] })
    expect(read(join(real, "keep.txt"))).toBe("keep")
    expect(lstatSync(join(root, ".term")).isSymbolicLink()).toBe(true)
  })

  test("a symlinked destination parent is never followed", () => {
    const root = scratch()
    const outside = scratch()
    write(join(root, ".term", "coordinator", "state.json"), "{}")
    symlinkSync(outside, join(root, ".goal-loop"))
    expect(migrateLegacyTermDir(root)).toEqual({ moved: [], repaired: [] })
    expect(existsSync(join(outside, "coordinator"))).toBe(false)
    expect(read(join(root, ".term", "coordinator", "state.json"))).toBe("{}")
    expect(lstatSync(join(root, ".goal-loop")).isSymbolicLink()).toBe(true)
  })

  test("entries move into their new homes and the emptied legacy root is removed", () => {
    const root = scratch()
    write(join(root, ".goal-loop", "existing.md"), "existing")
    write(join(root, ".term", "goal-loop", "AGENTS.md"), "agents")
    write(join(root, ".term", "goal-loop", "docs", "guide.md"), "guide")
    write(join(root, ".term", "coordinator", "state.json"), "{}")
    write(join(root, ".term", "loop", "queue.jsonl"), "")
    write(join(root, ".term", "changelog-pending", "note.md"), "note")
    write(join(root, ".term", ".gitignore"), "ignored\n")
    const migration = migrateLegacyTermDir(root)
    expect(migration.repaired).toEqual([])
    // Each destination that did not exist is renamed whole, so the directory entry is the move.
    expect(sorted(migration.moved)).toEqual(
      sorted([
        ".goal-loop/AGENTS.md",
        ".goal-loop/docs",
        ".goal-loop/coordinator",
        ".goal-loop/loop",
        ".goal-loop/changelog-pending",
        ".goal-loop/.gitignore",
      ]),
    )
    expect(existsSync(join(root, ".term"))).toBe(false)
    expect(read(join(root, ".goal-loop", "existing.md"))).toBe("existing")
    expect(read(join(root, ".goal-loop", "AGENTS.md"))).toBe("agents")
    expect(read(join(root, ".goal-loop", "docs", "guide.md"))).toBe("guide")
  })

  test("a destination collision keeps both sides and leaves the legacy entry", () => {
    const root = scratch()
    write(join(root, ".goal-loop", "AGENTS.md"), "new")
    write(join(root, ".term", "goal-loop", "AGENTS.md"), "old")
    expect(migrateLegacyTermDir(root).moved).toEqual([])
    expect(read(join(root, ".goal-loop", "AGENTS.md"))).toBe("new")
    expect(read(join(root, ".term", "goal-loop", "AGENTS.md"))).toBe("old")
    expect(existsSync(join(root, ".term"))).toBe(true)
  })

  test("two real directories merge entry by entry and the emptied source is removed", () => {
    const root = scratch()
    write(join(root, ".goal-loop", "coordinator", "keep.json"), "keep")
    write(join(root, ".term", "coordinator", "incoming.json"), "in")
    expect(migrateLegacyTermDir(root).moved).toEqual([".goal-loop/coordinator/incoming.json"])
    expect(read(join(root, ".goal-loop", "coordinator", "keep.json"))).toBe("keep")
    expect(read(join(root, ".goal-loop", "coordinator", "incoming.json"))).toBe("in")
    expect(existsSync(join(root, ".term"))).toBe(false)
  })

  test("a file where the directory should merge stays put", () => {
    const root = scratch()
    write(join(root, ".goal-loop", "coordinator"), "a file")
    write(join(root, ".term", "coordinator", "state.json"), "{}")
    expect(migrateLegacyTermDir(root).moved).toEqual([])
    expect(read(join(root, ".goal-loop", "coordinator"))).toBe("a file")
    expect(read(join(root, ".term", "coordinator", "state.json"))).toBe("{}")
  })

  test("symlink entries move as links, never following them", () => {
    const root = scratch()
    const outside = scratch()
    write(join(outside, "secret.txt"), "secret")
    write(join(root, ".goal-loop", "existing.md"), "existing")
    mkdirSync(join(root, ".term", "goal-loop"), { recursive: true })
    symlinkSync(outside, join(root, ".term", "goal-loop", "link"))
    expect(migrateLegacyTermDir(root).moved).toEqual([".goal-loop/link"])
    expect(lstatSync(join(root, ".goal-loop", "link")).isSymbolicLink()).toBe(true)
    expect(read(join(outside, "secret.txt"))).toBe("secret")
    expect(existsSync(join(root, ".term"))).toBe(false)
  })

  test("a second run is a no-op", () => {
    const root = scratch()
    write(join(root, ".term", "goal-loop", "AGENTS.md"), "agents")
    migrateLegacyTermDir(root)
    expect(migrateLegacyTermDir(root)).toEqual({ moved: [], repaired: [] })
  })
})

describe("repairMigratedLoopDir", () => {
  const configPath = (root: string): string => join(root, ".goal-loop", "loop", "config.json")
  const configDir = (root: string): unknown => (JSON.parse(read(configPath(root))) as { dir: unknown }).dir

  test("rewrites an absolute legacy queue dir and reports the file", () => {
    const root = scratch()
    write(configPath(root), JSON.stringify({ dir: join(root, ".term", "loop"), keep: 1 }))
    expect(migrateLegacyTermDir(root).repaired).toEqual([".goal-loop/loop/config.json"])
    expect(JSON.parse(read(configPath(root)))).toEqual({ dir: join(root, ".goal-loop", "loop"), keep: 1 })
  })

  test("rewrites a relative legacy queue dir", () => {
    const root = scratch()
    write(configPath(root), JSON.stringify({ dir: ".term/loop" }))
    migrateLegacyTermDir(root)
    expect(configDir(root)).toBe(join(root, ".goal-loop", "loop"))
  })

  test("keeps another recorded dir", () => {
    const root = scratch()
    write(configPath(root), JSON.stringify({ dir: "/opt/elsewhere" }))
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    expect(configDir(root)).toBe("/opt/elsewhere")
  })

  test("keeps the legacy dir while a collision leaves .term/loop in place", () => {
    const root = scratch()
    write(join(root, ".goal-loop", "loop", "queue.jsonl"), "new")
    write(join(root, ".term", "loop", "queue.jsonl"), "old")
    write(configPath(root), JSON.stringify({ dir: ".term/loop" }))
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    expect(configDir(root)).toBe(".term/loop")
    expect(read(join(root, ".term", "loop", "queue.jsonl"))).toBe("old")
  })

  test("a symlinked loop destination is not repaired through", () => {
    const root = scratch()
    const outside = scratch()
    const outsideConfig = join(outside, "loop", "config.json")
    write(outsideConfig, JSON.stringify({ dir: join(root, ".term", "loop") }))
    mkdirSync(join(root, ".goal-loop"))
    symlinkSync(join(outside, "loop"), join(root, ".goal-loop", "loop"))
    expect(migrateLegacyTermDir(root)).toEqual({ moved: [], repaired: [] })
    expect(JSON.parse(read(outsideConfig))).toEqual({ dir: join(root, ".term", "loop") })
    expect(lstatSync(join(root, ".goal-loop", "loop")).isSymbolicLink()).toBe(true)
  })

  test("malformed config is left to its own reader", () => {
    const root = scratch()
    write(configPath(root), "not json")
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    expect(read(configPath(root))).toBe("not json")
  })

  test("missing config is left alone", () => {
    const root = scratch()
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    expect(existsSync(configPath(root))).toBe(false)
  })

  test("an already-migrated config is untouched", () => {
    const root = scratch()
    const original = JSON.stringify({ dir: ".goal-loop/loop" })
    write(configPath(root), original)
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    expect(read(configPath(root))).toBe(original)
  })
})

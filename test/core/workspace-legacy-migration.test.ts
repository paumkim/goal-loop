import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { migrateLegacyWorkspace } from "../../src/core/foundation/workspace-legacy-migration.ts"
import { SCAFFOLD_BACKUP_REL } from "../../src/core/foundation/workspace-refresh.ts"

const ROOT = join(import.meta.dir, "..", "..")
const LEGACY_PATHS = ["DESIGN.md", "design/README.md", "design/tokens.css"] as const
const MARKER = ".goal-loop/scaffold-backup/legacy-workspace-migration.txt"
const BACKUP = ".goal-loop/scaffold-backup/legacy-workspace-migration"
const scratchDirs: string[] = []

afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-legacy-workspace-"))
  scratchDirs.push(dir)
  return dir
}

function gitRepo(): string {
  const root = scratch()
  execFileSync("git", ["init", "-q"], { cwd: root })
  return root
}

function oldBytes(rel: string): Buffer {
  return execFileSync("git", ["show", `a95af809:${rel}`], { cwd: ROOT })
}

function seedLegacy(root: string): void {
  for (const rel of LEGACY_PATHS) {
    const path = join(root, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, oldBytes(rel))
  }
}

function migrate(root: string, pluginRoot = scratch()) {
  return migrateLegacyWorkspace(root, pluginRoot)
}

function expectOriginals(root: string): void {
  for (const rel of LEGACY_PATHS) expect(existsSync(join(root, rel))).toBe(true)
}

describe("legacy workspace migration", () => {
  test("adopts exact files with backups, preserves originals, and is idempotent", () => {
    const root = gitRepo()
    const plugin = scratch()
    seedLegacy(root)
    const first = migrate(root, plugin)
    expect(first.adopted).toEqual([...LEGACY_PATHS])
    expect(first.existing).toEqual([...LEGACY_PATHS])
    expectOriginals(root)
    for (const rel of LEGACY_PATHS) {
      expect(readFileSync(join(root, BACKUP, rel)).equals(oldBytes(rel))).toBe(true)
    }
    expect(readFileSync(join(root, MARKER), "utf8")).toBe(`${[...LEGACY_PATHS].sort().join("\n")}\n`)

    const second = migrate(root, plugin)
    expect(second.adopted).toEqual([])
    expect(second.existing).toEqual([...LEGACY_PATHS])
    expect(readdirSync(join(root, SCAFFOLD_BACKUP_REL)).sort()).toEqual(["legacy-workspace-migration", "legacy-workspace-migration.txt"].sort())
  })

  test("preserves the whole set when any legacy file was edited", () => {
    const root = gitRepo()
    seedLegacy(root)
    writeFileSync(join(root, "DESIGN.md"), "edited by the project\n")
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expectOriginals(root)
    expect(migration.notes.join(" ")).toContain("content differs")
    expect(existsSync(join(root, SCAFFOLD_BACKUP_REL))).toBe(false)
  })

  test("never follows a legacy symlink", () => {
    const root = gitRepo()
    seedLegacy(root)
    const target = join(root, "tokens-target.css")
    writeFileSync(target, oldBytes("design/tokens.css"))
    rmSync(join(root, "design/tokens.css"))
    symlinkSync(target, join(root, "design/tokens.css"))
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expectOriginals(root)
    expect(readFileSync(target).equals(oldBytes("design/tokens.css"))).toBe(true)
  })

  test("leaves unknown design entries untouched without deleting them", () => {
    const root = gitRepo()
    seedLegacy(root)
    writeFileSync(join(root, "design/extra.txt"), "keep\n")
    const migration = migrate(root)
    expect(migration.adopted).toEqual([...LEGACY_PATHS])
    expectOriginals(root)
    expect(readFileSync(join(root, "design/extra.txt"), "utf8")).toBe("keep\n")
  })

  test("a symlinked design parent preserves the set", () => {
    const root = gitRepo()
    seedLegacy(root)
    const outside = scratch()
    rmSync(join(root, "design"), { recursive: true })
    symlinkSync(outside, join(root, "design"))
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expect(existsSync(join(root, "DESIGN.md"))).toBe(true)
    expect(readdirSync(outside)).toEqual([])
    expect(migration.notes.join(" ")).toContain("parent")
  })

  test("missing pluginRoot and the project's own checkout are no-ops", () => {
    const root = gitRepo()
    seedLegacy(root)
    expect(migrateLegacyWorkspace(root).adopted).toEqual([])
    expect(migrateLegacyWorkspace(root, root).adopted).toEqual([])
    expectOriginals(root)
    expect(existsSync(join(root, SCAFFOLD_BACKUP_REL))).toBe(false)
  })

  test("all supported opt-out spellings preserve files", () => {
    const root = gitRepo()
    seedLegacy(root)
    for (const option of ["1", "true", "yes", "on", " true "]) {
      const migration = migrateLegacyWorkspace(root, scratch(), { env: { ...process.env, GOAL_LOOP_NO_WORKSPACE_UPDATE: option } })
      expect(migration.adopted).toEqual([])
      expect(migration.notes.join(" ")).toContain("GOAL_LOOP_NO_WORKSPACE_UPDATE=true")
    }
    expectOriginals(root)
    expect(existsSync(join(root, SCAFFOLD_BACKUP_REL))).toBe(false)
  })

  test("a backup failure preserves sources and does not write the marker", () => {
    const root = gitRepo()
    seedLegacy(root)
    mkdirSync(join(root, BACKUP, "DESIGN.md"), { recursive: true })
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expectOriginals(root)
    expect(migration.notes.join(" ")).toContain("backup failed")
    expect(existsSync(join(root, MARKER))).toBe(false)
    rmSync(join(root, BACKUP, "DESIGN.md"), { recursive: true })
    const retry = migrate(root)
    expect(retry.adopted).toEqual([...LEGACY_PATHS])
    expectOriginals(root)
  })

  test("an invalid marker fails closed without changing files", () => {
    const root = gitRepo()
    seedLegacy(root)
    mkdirSync(join(root, SCAFFOLD_BACKUP_REL), { recursive: true })
    writeFileSync(join(root, MARKER), "unknown/path\n")
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expectOriginals(root)
    expect(migration.notes.join(" ")).toContain("unknown path")
  })
})

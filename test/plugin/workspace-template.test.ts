import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  ensureWorkspaceGeneration,
  ensureWorkspaceHygiene,
  ensureWorkspaceTemplate,
  PLUGIN_WORKSPACE_TEMPLATE_REL,
  PROJECT_GITIGNORE_RULES,
  TEMPLATE_KEEPER_FILE,
  WORKSPACE_TEMPLATE_REL,
} from "../../src/core/foundation/workspace-template.ts"
import { migrateLegacyWorkspace } from "../../src/core/foundation/workspace-legacy-migration.ts"
import { SCAFFOLD_BACKUP_REL } from "../../src/core/foundation/workspace-refresh.ts"

/** Scratch dirs this file created, removed when the file ends. */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-workspace-"))
  scratchDirs.push(dir)
  return dir
}
/** Write one file (parents created) relative to `root`. */
function seed(root: string, rel: string, content = "x"): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

describe("ensureWorkspaceTemplate", () => {
  test("materializes a nested template and is idempotent", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/apps/web/package.json`, "{}")
    seed(root, `${WORKSPACE_TEMPLATE_REL}/packages/ui/lib/index.ts`, "export {}")
    mkdirSync(join(root, WORKSPACE_TEMPLATE_REL, "docs/guidelines"), { recursive: true })
    const first = ensureWorkspaceTemplate(root)
    expect(first.created).toContain("apps/web/package.json")
    expect(first.created).toContain("packages/ui/lib/index.ts")
    expect(first.created).toContain("docs/guidelines/")
    expect(readFileSync(join(root, "packages/ui/lib/index.ts"), "utf8")).toBe("export {}")
    expect(existsSync(join(root, "docs/guidelines"))).toBe(true)
    const second = ensureWorkspaceTemplate(root)
    expect(second.created).toEqual([])
    expect(second.existing).toContain("apps/web/package.json")
    expect(second.existing).toContain("docs/guidelines/")
  })

  test("a project template wins over an optional plugin template, which fills the gaps", () => {
    const root = scratch()
    const plugin = scratch()
    seed(plugin, `${PLUGIN_WORKSPACE_TEMPLATE_REL}/README.md`, "plugin")
    seed(plugin, `${PLUGIN_WORKSPACE_TEMPLATE_REL}/only-plugin.txt`, "p")
    seed(root, `${WORKSPACE_TEMPLATE_REL}/README.md`, "project")
    ensureWorkspaceTemplate(root, plugin)
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe("project")
    expect(readFileSync(join(root, "only-plugin.txt"), "utf8")).toBe("p")
  })

  test("never overwrites an existing project file", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/SPEC.md`, "template")
    seed(root, "SPEC.md", "user")
    const materialized = ensureWorkspaceTemplate(root)
    expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe("user")
    expect(materialized.existing).toContain("SPEC.md")
    expect(materialized.created).not.toContain("SPEC.md")
  })

  test("skips a symlink with a note instead of following a possible cycle", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/real.txt`, "real")
    symlinkSync(join(root, WORKSPACE_TEMPLATE_REL, "real.txt"), join(root, WORKSPACE_TEMPLATE_REL, "linked.txt"))
    const materialized = ensureWorkspaceTemplate(root)
    expect(existsSync(join(root, "linked.txt"))).toBe(false)
    expect(existsSync(join(root, "real.txt"))).toBe(true)
    expect(materialized.notes.some((note) => note.includes("skipped symlink"))).toBe(true)
  })

  test("skips a project template root or parent that symlinks outside the workspace", () => {
    for (const kind of ["root", "parent"] as const) {
      const root = scratch()
      const outside = scratch()
      seed(outside, kind === "root" ? "outside.txt" : "workspace-template/outside.txt", `outside-${kind}`)
      if (kind === "root") {
        mkdirSync(join(root, ".goal-loop"), { recursive: true })
        symlinkSync(outside, join(root, WORKSPACE_TEMPLATE_REL), "dir")
      } else {
        symlinkSync(outside, join(root, ".goal-loop"), "dir")
      }
      const materialized = ensureWorkspaceTemplate(root)
      expect(materialized.created).not.toContain("outside.txt")
      expect(existsSync(join(root, "outside.txt"))).toBe(false)
      expect(materialized.notes.some((note) => note.includes("template skipped"))).toBe(true)
    }
  })

  test("keeps the executable bit", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/script/run.sh`, "#!/bin/sh\n")
    chmodSync(join(root, WORKSPACE_TEMPLATE_REL, "script/run.sh"), 0o755)
    ensureWorkspaceTemplate(root)
    expect(statSync(join(root, "script/run.sh")).mode & 0o111).not.toBe(0)
  })

  test("a template directory colliding with a file is reported, not written through", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/apps/package.json`, "{}")
    writeFileSync(join(root, "apps"), "keep")
    const materialized = ensureWorkspaceTemplate(root)
    expect(materialized.notes.some((note) => note.includes("destination is not a directory"))).toBe(true)
    expect(existsSync(join(root, "apps/package.json"))).toBe(false)
    expect(readFileSync(join(root, "apps"), "utf8")).toBe("keep")
  })

  test("a .gitkeep entry marks a directory without copying the keeper into the project", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/assets/sprites/${TEMPLATE_KEEPER_FILE}`)
    const materialized = ensureWorkspaceTemplate(root)
    expect(materialized.created).toContain("assets/sprites/")
    expect(existsSync(join(root, "assets/sprites"))).toBe(true)
    expect(existsSync(join(root, "assets/sprites", TEMPLATE_KEEPER_FILE))).toBe(false)
  })

  test("no template anywhere is a silent no-op", () => {
    const materialized = ensureWorkspaceTemplate(scratch())
    expect(materialized).toEqual({ created: [], existing: [], notes: [] })
  })

  test("does not generate design identity files without a project template", () => {
    const root = scratch()
    const plugin = join(import.meta.dir, "..", "..")
    const materialized = ensureWorkspaceTemplate(root, plugin)
    expect(materialized.created).toEqual([])
    expect(existsSync(join(root, "DESIGN.md"))).toBe(false)
    expect(existsSync(join(root, "design"))).toBe(false)
  })
})

describe("ensureWorkspaceGeneration", () => {
  test("reports preserved legacy paths without changing the generation result shape", () => {
    const root = scratch()
    seed(root, "DESIGN.md", "project-owned design\n")
    const generation = ensureWorkspaceGeneration(root, scratch())
    expect(generation.existing).toContain("DESIGN.md")
    expect(generation.notes.some((note) => note.includes("content differs"))).toBe(true)
    expect(Object.keys(generation).sort()).toEqual(["created", "existing", "notes"])
  })
})

describe("legacy workspace migration", () => {
  const gitRepo = (): string => {
    const root = scratch()
    execFileSync("git", ["init", "-q"], { cwd: root })
    return root
  }
  const legacyPaths = ["DESIGN.md", "design/README.md", "design/tokens.css"] as const
  const marker = ".goal-loop/scaffold-backup/legacy-workspace-migration.txt"
  const backupDir = ".goal-loop/scaffold-backup/legacy-workspace-migration"
  const repoRoot = join(import.meta.dir, "..", "..")
  const oldBytes = (rel: string): Buffer => execFileSync("git", ["show", `a95af809:${rel}`], { cwd: repoRoot })
  const seedLegacy = (root: string): void => {
    for (const rel of legacyPaths) {
      const path = join(root, rel)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, oldBytes(rel))
    }
  }
  const migrate = (root: string, pluginRoot = scratch()) => migrateLegacyWorkspace(root, pluginRoot)
  const expectOriginals = (root: string): void => {
    for (const rel of legacyPaths) expect(existsSync(join(root, rel))).toBe(true)
  }

  test("adopts exact files with backups, preserves originals, and is idempotent", () => {
    const root = gitRepo()
    const plugin = scratch()
    seedLegacy(root)
    const first = migrate(root, plugin)
    expect(first.adopted).toEqual([...legacyPaths])
    expect(first.existing).toEqual([...legacyPaths])
    expectOriginals(root)
    for (const rel of legacyPaths) {
      expect(readFileSync(join(root, backupDir, rel)).equals(oldBytes(rel))).toBe(true)
    }
    expect(readFileSync(join(root, marker), "utf8")).toBe(`${[...legacyPaths].sort().join("\n")}\n`)

    const second = migrate(root, plugin)
    expect(second.adopted).toEqual([])
    expect(second.existing).toEqual([...legacyPaths])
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
    expect(migration.adopted).toEqual([...legacyPaths])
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
    mkdirSync(join(root, backupDir, "DESIGN.md"), { recursive: true })
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expectOriginals(root)
    expect(migration.notes.join(" ")).toContain("backup failed")
    expect(existsSync(join(root, marker))).toBe(false)
    rmSync(join(root, backupDir, "DESIGN.md"), { recursive: true })
    const retry = migrate(root)
    expect(retry.adopted).toEqual([...legacyPaths])
    expectOriginals(root)
  })

  test("an invalid marker fails closed without changing files", () => {
    const root = gitRepo()
    seedLegacy(root)
    mkdirSync(join(root, SCAFFOLD_BACKUP_REL), { recursive: true })
    writeFileSync(join(root, marker), "unknown/path\n")
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expectOriginals(root)
    expect(migration.notes.join(" ")).toContain("unknown path")
  })
})

describe("ensureWorkspaceHygiene", () => {
  test("appends the project gitignore rules once and keeps existing lines", () => {
    const root = scratch()
    writeFileSync(join(root, ".gitignore"), "dist/\n")
    const first = ensureWorkspaceHygiene(root)
    expect(first.notes.some((note) => note.includes("gitignore: added"))).toBe(true)
    const content = readFileSync(join(root, ".gitignore"), "utf8")
    expect(content).toContain("dist/")
    for (const rule of PROJECT_GITIGNORE_RULES) expect(content).toContain(rule)
    ensureWorkspaceHygiene(root)
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(content)
  })

  test("names an unborn HEAD so the missing dev branch has a reason", () => {
    const root = scratch()
    mkdirSync(join(root, ".git"), { recursive: true })
    const hygiene = ensureWorkspaceHygiene(root)
    expect(hygiene.notes.some((note) => note.includes("HEAD is unborn"))).toBe(true)
  })
})

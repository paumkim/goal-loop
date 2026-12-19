import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  applyWorkspaceEvolution,
  detectWorkspaceSignals,
  formatWorkspacePlan,
  formatWorkspaceResult,
  normalizeWorkspaceArea,
  planWorkspaceEvolution,
  scanWorkspaceShape,
  WORKSPACE_AREA_CAP,
  workspaceTemplateAreas,
} from "../../src/core/foundation/workspace-evolution.ts"
import { TEMPLATE_KEEPER_FILE, WORKSPACE_TEMPLATE_REL } from "../../src/core/foundation/workspace-template.ts"

/** Scratch dirs this file created, removed when the file ends. */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-evolution-"))
  scratchDirs.push(dir)
  return dir
}
/** Write one file (parents created) relative to `root`. */
function seed(root: string, rel: string, content = "x"): void {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

describe("scanWorkspaceShape", () => {
  test("captures top-level project directories and ignores tooling, runtime and generated entries", () => {
    const root = scratch()
    for (const dir of ["src", "assets", "public", "tests", "node_modules", "dist", "worktree", ".git", ".goal-loop", ".agents"]) {
      mkdirSync(join(root, dir), { recursive: true })
    }
    writeFileSync(join(root, "package.json"), "{}")
    const shape = scanWorkspaceShape(root)
    expect(shape.areas).toEqual(["assets", "public", "src", "tests"])
    expect(shape.ignored).toContain("node_modules")
    expect(shape.ignored).toContain("worktree")
    expect(shape.ignored).toContain(".git")
    expect(shape.ignored).toContain(".goal-loop")
    expect(shape.ignored).toContain("dist")
    // A plain file is not an area either; only directories are.
    expect(shape.areas).not.toContain("package.json")
  })

  test("skips a symlink with a note instead of recording a path that may point anywhere", () => {
    const root = scratch()
    mkdirSync(join(root, "real"), { recursive: true })
    symlinkSync(join(root, "real"), join(root, "linked"))
    const shape = scanWorkspaceShape(root)
    expect(shape.areas).toEqual(["real"])
    expect(shape.notes.some((note) => note.includes("skipped symlink"))).toBe(true)
  })

  test("a file path reads as an empty shape, never a throw", () => {
    const root = scratch()
    const file = join(root, "plain.txt")
    writeFileSync(file, "x")
    const shape = scanWorkspaceShape(file)
    expect(shape.root).toBe(file)
    expect(shape.areas).toEqual([])
    expect(shape.ignored).toEqual([])
  })

  test("anchors at the repository root, so a subfolder never looks like the whole project", () => {
    const root = scratch()
    mkdirSync(join(root, ".git"), { recursive: true })
    mkdirSync(join(root, "src", "deep"), { recursive: true })
    const shape = scanWorkspaceShape(join(root, "src", "deep"))
    expect(shape.root).toBe(root)
    expect(shape.areas).toEqual(["src"])
  })
})

describe("detectWorkspaceSignals", () => {
  test("reads project-kind hints from markers and dependency names", () => {
    const root = scratch()
    seed(root, "package.json", JSON.stringify({ dependencies: { react: "1", vite: "2" } }))
    writeFileSync(join(root, "index.html"), "<html></html>")
    expect(detectWorkspaceSignals(root)).toContain("website (index.html)")
    expect(detectWorkspaceSignals(root)).toContain("web app (component framework)")
    expect(detectWorkspaceSignals(root)).toContain("bundler")
  })

  test("a malformed package.json is a note, never a throw", () => {
    const root = scratch()
    seed(root, "package.json", "{ not json")
    const notes: string[] = []
    expect(detectWorkspaceSignals(root, notes)).toEqual([])
    expect(notes.some((note) => note.includes("could not be parsed"))).toBe(true)
  })

  test("detects a game engine from its project markers", () => {
    const root = scratch()
    seed(root, "project.godot", "")
    seed(root, "Assets/Scenes/Main.unity", "")
    seed(root, "ProjectSettings/ProjectVersion.txt", "")
    const signals = detectWorkspaceSignals(root)
    expect(signals).toContain("game (Godot)")
    expect(signals).toContain("game (Unity)")
  })
})

describe("workspaceTemplateAreas and planWorkspaceEvolution", () => {
  test("a nested blueprint entry covers its top-level ancestor", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/assets/sprites/${TEMPLATE_KEEPER_FILE}`)
    mkdirSync(join(root, "assets"), { recursive: true })
    mkdirSync(join(root, "src"), { recursive: true })
    expect(workspaceTemplateAreas(root)).toEqual(["assets", "assets/sprites"])
    const plan = planWorkspaceEvolution(root)
    expect(plan.additions).toEqual(["src"])
  })

  test("reports blueprint areas the project lacks as pending, without touching them", () => {
    const root = scratch()
    seed(root, `${WORKSPACE_TEMPLATE_REL}/content/${TEMPLATE_KEEPER_FILE}`)
    const plan = planWorkspaceEvolution(root)
    expect(plan.pending).toEqual(["content"])
    expect(plan.additions).toEqual([])
  })

  test("an entry listed but no longer stat-able is ignored, never thrown", () => {
    const root = scratch()
    mkdirSync(join(root, "area"), { recursive: true })
    // Readable but not searchable: readdir lists the name, lstat of the child fails EACCES.
    chmodSync(root, 0o400)
    try {
      let staged = false
      try { lstatSync(join(root, "area")) } catch { staged = true }
      if (!staged) return
      const shape = scanWorkspaceShape(root)
      expect(shape.areas).toEqual([])
      expect(shape.ignored).toContain("area")
    } finally {
      chmodSync(root, 0o700)
    }
  })

  test("a blueprint entry listed but no longer stat-able is skipped, never thrown", () => {
    const root = scratch()
    const templateDir = join(root, WORKSPACE_TEMPLATE_REL)
    seed(root, `${WORKSPACE_TEMPLATE_REL}/sub/${TEMPLATE_KEEPER_FILE}`)
    seed(root, `${WORKSPACE_TEMPLATE_REL}/sub/child.txt`)
    // The walk lists `sub`, then cannot stat a child: the area itself stays recorded.
    chmodSync(join(templateDir, "sub"), 0o400)
    try {
      let staged = false
      try { lstatSync(join(templateDir, "sub", "child.txt")) } catch { staged = true }
      if (!staged) return
      expect(workspaceTemplateAreas(root)).toEqual(["sub"])
    } finally {
      chmodSync(join(templateDir, "sub"), 0o700)
    }
  })

  test("caps the proposal so a noisy root cannot flood the blueprint", () => {
    const root = scratch()
    for (let index = 0; index < WORKSPACE_AREA_CAP + 3; index++) mkdirSync(join(root, `area-${String(index).padStart(2, "0")}`))
    const plan = planWorkspaceEvolution(root)
    expect(plan.additions.length).toBe(WORKSPACE_AREA_CAP)
    expect(plan.notes.some((note) => note.includes("only the first"))).toBe(true)
  })
})

describe("normalizeWorkspaceArea", () => {
  test("normalizes separators and a leading ./", () => {
    expect(normalizeWorkspaceArea("./src/components/")).toEqual({ area: "src/components" })
    expect(normalizeWorkspaceArea("assets\\sprites")).toEqual({ area: "assets/sprites" })
  })

  test("refuses paths that could escape the root or record tooling state", () => {
    for (const raw of ["", "../outside", "src/../..", "/abs", "C:\\win", ".git", ".goal-loop/loop", "node_modules/x", "a/b/c/d/e"]) {
      expect("reason" in normalizeWorkspaceArea(raw), raw).toBe(true)
    }
  })
})

describe("applyWorkspaceEvolution", () => {
  test("records missing areas as keeper markers and creates them in the project, idempotently", () => {
    const root = scratch()
    mkdirSync(join(root, "src"), { recursive: true })
    mkdirSync(join(root, "assets"), { recursive: true })
    const first = applyWorkspaceEvolution(root)
    expect(first.recorded).toEqual(["assets", "src"])
    expect(first.created).toEqual([])
    expect(first.existing).toEqual(["assets", "src"])
    expect(readFileSync(join(root, WORKSPACE_TEMPLATE_REL, "assets", TEMPLATE_KEEPER_FILE), "utf8")).toBe("")
    const second = applyWorkspaceEvolution(root)
    expect(second.recorded).toEqual([])
    expect(workspaceTemplateAreas(root)).toEqual(["assets", "src"])
    const explicit = applyWorkspaceEvolution(root, { explicit: ["assets"] })
    expect(explicit.recorded).toEqual([])
    expect(explicit.notes.some((note) => note.includes("already recorded"))).toBe(true)
  })

  test("creates a project directory the blueprint records, and never overwrites existing content", () => {
    const root = scratch()
    mkdirSync(join(root, "content"), { recursive: true })
    writeFileSync(join(root, "content", "keep.md"), "user")
    applyWorkspaceEvolution(root)
    expect(readFileSync(join(root, "content", "keep.md"), "utf8")).toBe("user")
  })

  test("explicit paths record exactly those areas, deeper than the automatic top level", () => {
    const root = scratch()
    const result = applyWorkspaceEvolution(root, { explicit: ["assets/sprites", "src/components", "bad/../escape", ".git"] })
    expect(result.recorded).toEqual(["assets/sprites", "src/components"])
    expect(result.created).toContain("assets/sprites")
    expect(result.created).toContain("src/components")
    expect(result.notes.some((note) => note.includes("bad/../escape"))).toBe(true)
    expect(result.notes.some((note) => note.includes(".git"))).toBe(true)
    expect(workspaceTemplateAreas(root)).toEqual(["assets", "assets/sprites", "src", "src/components"])
  })

  test("a project path that is a file is not recorded as a directory", () => {
    const root = scratch()
    writeFileSync(join(root, "data"), "file")
    const result = applyWorkspaceEvolution(root, { explicit: ["data"] })
    expect(result.recorded).toEqual([])
    expect(result.notes.some((note) => note.includes("exists as a file"))).toBe(true)
  })

  test("refuses project symlinks that would write outside the root", () => {
    const root = scratch()
    const outside = scratch()
    symlinkSync(outside, join(root, "linked"))
    const evolution = applyWorkspaceEvolution(root, { explicit: ["linked", "linked/nested"] })
    expect(evolution.recorded).toEqual([])
    expect(evolution.created).toEqual([])
    expect(existsSync(join(outside, "nested"))).toBe(false)
    expect(existsSync(join(root, WORKSPACE_TEMPLATE_REL, "linked", TEMPLATE_KEEPER_FILE))).toBe(false)
    expect(evolution.notes.filter((note) => note.includes("escapes the project root"))).toHaveLength(2)
  })

  test("refuses a symlinked blueprint destination before creating the project directory", () => {
    const root = scratch()
    const outside = scratch()
    const templateRoot = join(root, WORKSPACE_TEMPLATE_REL)
    mkdirSync(dirname(templateRoot), { recursive: true })
    symlinkSync(outside, templateRoot)
    const evolution = applyWorkspaceEvolution(root, { explicit: ["safe/nested"] })
    expect(evolution.recorded).toEqual([])
    expect(evolution.created).toEqual([])
    expect(existsSync(join(root, "safe"))).toBe(false)
    expect(existsSync(join(outside, "safe", TEMPLATE_KEEPER_FILE))).toBe(false)
    expect(evolution.notes.some((note) => note.includes("escapes the project root"))).toBe(true)
  })

  test("an unreadable project path is left untouched with a note", () => {
    const root = scratch()
    const blocked = join(root, "blocked")
    mkdirSync(blocked, { recursive: true })
    chmodSync(blocked, 0o600)
    try {
      // Root ignores modes, so the unreadable fault cannot be staged there.
      let staged = false
      try { lstatSync(join(blocked, "sub")) } catch (error) { staged = (error as NodeJS.ErrnoException).code !== "ENOENT" }
      if (!staged) return
      const result = applyWorkspaceEvolution(root, { explicit: ["blocked/sub"] })
      expect(result.recorded).toEqual([])
      expect(result.notes.some((note) => note.includes("project path presence is unknown; left untouched"))).toBe(true)
    } finally {
      chmodSync(blocked, 0o700)
    }
  })

  test("an unreadable blueprint path is left untouched with a note", () => {
    const root = scratch()
    mkdirSync(join(root, "present"), { recursive: true })
    const blueprint = join(root, WORKSPACE_TEMPLATE_REL, "present")
    mkdirSync(blueprint, { recursive: true })
    chmodSync(blueprint, 0o600)
    try {
      let staged = false
      try { lstatSync(join(blueprint, TEMPLATE_KEEPER_FILE)) } catch (error) { staged = (error as NodeJS.ErrnoException).code !== "ENOENT" }
      if (!staged) return
      const result = applyWorkspaceEvolution(root, { explicit: ["present"] })
      expect(result.recorded).toEqual([])
      expect(result.existing).toEqual(["present"])
      expect(result.notes.some((note) => note.includes("blueprint path presence is unknown; left untouched"))).toBe(true)
    } finally {
      chmodSync(blueprint, 0o700)
    }
  })

  test("a blueprint path blocked by a file is reported as already recorded", () => {
    const root = scratch()
    mkdirSync(join(root, WORKSPACE_TEMPLATE_REL), { recursive: true })
    writeFileSync(join(root, WORKSPACE_TEMPLATE_REL, "data"), "blocks the blueprint dir")
    const result = applyWorkspaceEvolution(root, { explicit: ["data"] })
    expect(result.created).toEqual(["data"])
    expect(result.recorded).toEqual([])
    expect(result.notes.some((note) => note.includes("already recorded in the blueprint"))).toBe(true)
  })

  test("a read-only project root leaves the area uncreated with a note", () => {
    const root = scratch()
    chmodSync(root, 0o500)
    try {
      // Root ignores modes: probe by creating and removing an entry instead.
      let staged = false
      try {
        mkdirSync(join(root, "probe"))
        rmSync(join(root, "probe"), { recursive: true, force: true })
      } catch {
        staged = true
      }
      if (!staged) return
      const result = applyWorkspaceEvolution(root, { explicit: ["newarea"] })
      expect(result.created).toEqual([])
      expect(result.notes.some((note) => note.includes("could not create the project directory"))).toBe(true)
    } finally {
      chmodSync(root, 0o700)
    }
  })
})

describe("formatters", () => {
  test("plan and result render compact fact lines", () => {
    const root = scratch()
    mkdirSync(join(root, "src"), { recursive: true })
    const planText = formatWorkspacePlan(planWorkspaceEvolution(root))
    expect(planText).toContain("workspace blueprint:")
    expect(planText).toContain("missing from blueprint (1): src")
    const resultText = formatWorkspaceResult(applyWorkspaceEvolution(root))
    expect(resultText).toContain("recorded (1): src")
  })
})

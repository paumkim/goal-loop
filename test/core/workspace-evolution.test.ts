import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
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

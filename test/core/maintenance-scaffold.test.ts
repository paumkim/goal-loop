import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensureMaintenanceScaffold, ensureStartupScaffold } from "../../src/core/foundation/bootstrap.ts"
import { MAINTENANCE_END_MARKER, MAINTENANCE_START_MARKER } from "../../src/core/foundation/workflow.ts"

/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-maintenance-"))
  process.on("exit", () => rmSync(dir, { recursive: true }))
  return dir
}

/** A plain git repository with no stack markers. */
function gitRepo(): string {
  const dir = scratch()
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}

const SCAFFOLD_FILES = [
  "GLOSSARY.md",
  "CONVENTIONS.md",
  "docs/adr/0001-vertical-slice-boundaries.md",
  "scripts/check-boundaries.mjs",
  "AGENTS.md",
] as const

describe("ensureMaintenanceScaffold", () => {
  test("creates the full scaffold in a fresh directory", () => {
    const root = gitRepo()
    const result = ensureMaintenanceScaffold(root)
    for (const rel of SCAFFOLD_FILES) {
      expect(result.created).toContain(rel)
      expect(readFileSync(join(root, rel), "utf8").length).toBeGreaterThan(0)
    }

    const glossary = readFileSync(join(root, "GLOSSARY.md"), "utf8")
    expect(glossary).toContain("Canonical:")
    expect(glossary).toContain("Do NOT call it:")
    expect(glossary).toContain("TODO")

    const conventions = readFileSync(join(root, "CONVENTIONS.md"), "utf8")
    expect(conventions).toContain("app -> features -> shared")
    expect(conventions).toContain("dependency-cruiser")
    expect(conventions).toContain("import-linter")
    expect(conventions).toContain("ArchUnit")

    const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(agents).toContain(MAINTENANCE_START_MARKER)
    expect(agents).toContain(MAINTENANCE_END_MARKER)
    expect(agents).toContain("GLOSSARY.md")
    expect(agents).toContain("CONVENTIONS.md")
    expect(agents).toContain("docs/adr/")
  })

  test("a second run does not overwrite edited content and keeps the AGENTS block exactly once", () => {
    const root = gitRepo()
    ensureMaintenanceScaffold(root)
    writeFileSync(join(root, "GLOSSARY.md"), "# My Glossary\n")
    writeFileSync(join(root, "CONVENTIONS.md"), "# My Conventions\n")
    writeFileSync(join(root, "docs/adr/0001-vertical-slice-boundaries.md"), "# Custom ADR\n")

    const second = ensureMaintenanceScaffold(root)
    expect(second.created).toEqual([])
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# My Glossary\n")
    expect(readFileSync(join(root, "CONVENTIONS.md"), "utf8")).toBe("# My Conventions\n")
    expect(readFileSync(join(root, "docs/adr/0001-vertical-slice-boundaries.md"), "utf8")).toBe("# Custom ADR\n")
    expect(readFileSync(join(root, "AGENTS.md"), "utf8").split(MAINTENANCE_START_MARKER).length - 1).toBe(1)
  })

  test("preserves pre-existing GLOSSARY and CONVENTIONS", () => {
    const root = gitRepo()
    writeFileSync(join(root, "GLOSSARY.md"), "# Existing glossary\n")
    writeFileSync(join(root, "CONVENTIONS.md"), "# Existing conventions\n")
    const result = ensureMaintenanceScaffold(root)
    expect(result.existing).toContain("GLOSSARY.md")
    expect(result.existing).toContain("CONVENTIONS.md")
    expect(result.created).not.toContain("GLOSSARY.md")
    expect(result.created).not.toContain("CONVENTIONS.md")
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# Existing glossary\n")
    expect(readFileSync(join(root, "CONVENTIONS.md"), "utf8")).toBe("# Existing conventions\n")
  })

  test("appends the AGENTS pointer once and keeps existing content", () => {
    const root = gitRepo()
    writeFileSync(join(root, "AGENTS.md"), "# Project rules\n\nKeep it small.\n")
    ensureMaintenanceScaffold(root)
    const first = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(first).toContain("# Project rules")
    expect(first.split(MAINTENANCE_START_MARKER).length - 1).toBe(1)

    ensureMaintenanceScaffold(root)
    const second = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(second).toBe(first)
    expect(second.split(MAINTENANCE_START_MARKER).length - 1).toBe(1)
    expect(second.split(MAINTENANCE_END_MARKER).length - 1).toBe(1)
  })

  test("adds package.json scripts.check only when missing and never clobbers one", () => {
    const root = gitRepo()
    writeFileSync(join(root, "package.json"), `${JSON.stringify({ name: "x", scripts: { build: "tsc" } }, null, 2)}\n`)
    ensureMaintenanceScaffold(root)
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    expect(pkg.scripts.check).toBe("node scripts/check-boundaries.mjs")
    expect(pkg.scripts.build).toBe("tsc")

    const before = readFileSync(join(root, "package.json"), "utf8")
    ensureMaintenanceScaffold(root)
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe(before)

    const other = gitRepo()
    writeFileSync(join(other, "package.json"), `${JSON.stringify({ scripts: { check: "make check" } }, null, 2)}\n`)
    ensureMaintenanceScaffold(other)
    expect(JSON.parse(readFileSync(join(other, "package.json"), "utf8")).scripts.check).toBe("make check")
  })

  test("the boundary starter no-ops cleanly when it cannot infer a stack", () => {
    const root = scratch()
    ensureMaintenanceScaffold(root)
    const run = spawnSync(process.execPath, [join(root, "scripts/check-boundaries.mjs")], { cwd: root, encoding: "utf8" })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("detected stack: unknown")
    expect(run.stdout).toContain("app -> features -> shared")
  })
})

describe("startup integration", () => {
  test("git startup provisions the maintenance scaffold", () => {
    const root = gitRepo()
    const result = ensureStartupScaffold({ projectRoot: root })
    for (const rel of SCAFFOLD_FILES) expect(result.created).toContain(rel)
  })

  test("non-git dirs keep runtime-only behavior (no maintenance scaffold)", () => {
    const root = scratch()
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.join(" ")).toContain("runtime-only")
    for (const rel of SCAFFOLD_FILES) {
      expect(() => readFileSync(join(root, rel), "utf8")).toThrow()
    }
  })
})
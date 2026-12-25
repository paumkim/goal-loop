import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensureMaintenanceScaffold, ensureStartupScaffold } from "../../src/core/foundation/bootstrap.ts"
import { conventionsTemplate, MAINTENANCE_END_MARKER, MAINTENANCE_START_MARKER, maintenanceCheckCommand, maintenancePointerBlock } from "../../src/core/foundation/workflow.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-maintenance-"))
  scratchDirs.push(dir)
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
  "script/check-boundaries.mjs",
  "AGENTS.md",
  ".goal-loop/approvals.md",
] as const

describe("ensureMaintenanceScaffold", () => {
describe("this repo's committed scaffold wiring", () => {
  const root = join(import.meta.dir, "../..")

  test("package.json wires the boundary check the scaffold adds", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }
    expect(pkg.scripts?.["check:boundaries"]).toBe("node script/check-boundaries.mjs")
  })

  test(".gitignore ignores the loop daemon's runtime directory and the coordinator's live state", () => {
    const gitignore = readFileSync(join(root, ".gitignore"), "utf8")
    expect(gitignore).toContain(".goal-loop/loop/")
    expect(gitignore).toContain(".goal-loop/coordinator/state.json")
  })

  test("AGENTS.md carries the current maintenance pointer block", () => {
    // The startup refresh rewrites the block between the markers whenever it differs from
    // the generator, so a stale committed block is perpetual uncommitted dirt that every
    // merge has to stash around. Pin it to what the generator would write.
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(agents).toContain(maintenancePointerBlock(maintenanceCheckCommand(root)))
  })
})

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

  test("leaves an existing but unreadable AGENTS.md unchanged", () => {
    const root = gitRepo()
    const agentsPath = join(root, "AGENTS.md")
    const original = "# Project rules\n\nKeep it small.\n"
    writeFileSync(agentsPath, original)
    chmodSync(agentsPath, 0o200)
    try {
      let readable = true
      try {
        readFileSync(agentsPath, "utf8")
      } catch {
        readable = false
      }
      // Root ignores file modes, so the unreadable fault cannot be staged there.
      if (!readable) {
        const result = ensureMaintenanceScaffold(root)
        expect(result.created).not.toContain("AGENTS.md")
        expect(result.existing).toContain("AGENTS.md")
        expect(result.notes.some((note) => note.includes("could not be read"))).toBe(true)
        chmodSync(agentsPath, 0o600)
        expect(readFileSync(agentsPath, "utf8")).toBe(original)
      }
    } finally {
      chmodSync(agentsPath, 0o600)
    }
  })

  test("adds a scripts.check:boundaries starter and never clobbers one or the conventional check", () => {
    const root = gitRepo()
    writeFileSync(join(root, "package.json"), `${JSON.stringify({ name: "x", scripts: { build: "tsc" } }, null, 2)}\n`)
    ensureMaintenanceScaffold(root)
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    expect(pkg.scripts["check:boundaries"]).toBe("node script/check-boundaries.mjs")
    expect(pkg.scripts.build).toBe("tsc")
    // The starter exits 0, so it must not masquerade as the real project check.
    expect(pkg.scripts.check).toBeUndefined()

    const before = readFileSync(join(root, "package.json"), "utf8")
    ensureMaintenanceScaffold(root)
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe(before)

    const other = gitRepo()
    writeFileSync(join(other, "package.json"), `${JSON.stringify({ scripts: { check: "make check" } }, null, 2)}\n`)
    ensureMaintenanceScaffold(other)
    const otherPkg = JSON.parse(readFileSync(join(other, "package.json"), "utf8")).scripts
    expect(otherPkg.check).toBe("make check")
    expect(otherPkg["check:boundaries"]).toBe("node script/check-boundaries.mjs")
  })

  test("adds the boundary script without reformatting the rest of package.json", () => {
    const root = gitRepo()
    const original = `{\n  "name": "x",\n  "scripts": {\n    "build": "tsc"\n  }\n}\n`
    writeFileSync(join(root, "package.json"), original)
    ensureMaintenanceScaffold(root)
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe(
      `{\n  "name": "x",\n  "scripts": {\n    "check:boundaries": "node script/check-boundaries.mjs",\n    "build": "tsc"\n  }\n}\n`,
    )
  })

  test("matches the file's own indentation when adding the boundary script", () => {
    const root = gitRepo()
    writeFileSync(join(root, "package.json"), `{\n    "name": "x",\n    "scripts": {}\n}\n`)
    ensureMaintenanceScaffold(root)
    const after = readFileSync(join(root, "package.json"), "utf8")
    expect(after).toBe(`{\n    "name": "x",\n    "scripts": {\n        "check:boundaries": "node script/check-boundaries.mjs"\n    }\n}\n`)
  })

  test("a malformed package.json leaves a trace in notes and is preserved unchanged", () => {
    const root = gitRepo()
    writeFileSync(join(root, "package.json"), "{ not json")
    const result = ensureMaintenanceScaffold(root)
    expect(result.notes.some((note) => note.includes("package.json") && note.includes("could not be read or updated"))).toBe(true)
    expect(result.created).not.toContain("package.json")
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe("{ not json")
  })

  test("a package.json with a non-object root leaves an invalid-shape trace and is preserved unchanged", () => {
    // Parseable JSON that is not a package object (array/scalar/null) previously read its
    // `scripts` as absent and skipped the boundary script with no trace at all (null threw in
    // by accident with a leaking TypeError).
    for (const raw of ['["x"]', '"x"', "42", "null", "true"]) {
      const root = gitRepo()
      writeFileSync(join(root, "package.json"), `${raw}\n`)
      const result = ensureMaintenanceScaffold(root)
      expect(result.notes.some((note) => note.includes("package.json") && note.includes("has invalid shape"))).toBe(true)
      expect(result.created).not.toContain("package.json")
      expect(result.existing).toContain("package.json")
      expect(readFileSync(join(root, "package.json"), "utf8")).toBe(`${raw}\n`)
    }
  })

  test("a package.json with a non-object scripts field is preserved unchanged instead of gaining a duplicate scripts key", () => {
    // A string/array/null `scripts` previously fell through to `insertScriptEntry`, which
    // appended a second `scripts` object and shadowed the user's field in the rewritten file.
    for (const raw of ['{"name":"x","scripts":"nope"}', '{"name":"x","scripts":[1,2]}', '{"name":"x","scripts":null}']) {
      const root = gitRepo()
      writeFileSync(join(root, "package.json"), `${raw}\n`)
      const result = ensureMaintenanceScaffold(root)
      expect(result.notes.some((note) => note.includes("package.json") && note.includes("has invalid shape"))).toBe(true)
      expect(result.created).not.toContain("package.json")
      expect(readFileSync(join(root, "package.json"), "utf8")).toBe(`${raw}\n`)
    }
  })

  test("a present but invalid boundary script is traced and preserved unchanged", () => {
    for (const value of [42, null, "", "   "]) {
      const root = gitRepo()
      const original = `${JSON.stringify({ scripts: { "check:boundaries": value } })}\n`
      writeFileSync(join(root, "package.json"), original)
      const result = ensureMaintenanceScaffold(root)
      expect(result.notes.some((note) => note.includes("package.json") && note.includes("has invalid shape"))).toBe(true)
      expect(result.existing).toContain("package.json")
      expect(readFileSync(join(root, "package.json"), "utf8")).toBe(original)
    }
  })

  test("an unreadable package.json leaves a trace in notes", () => {
    const root = gitRepo()
    // A directory where the package file should be: the read fails with EISDIR, not ENOENT.
    mkdirSync(join(root, "package.json"), { recursive: true })
    const result = ensureMaintenanceScaffold(root)
    expect(result.notes.some((note) => note.includes("package.json") && note.includes("could not be read or updated"))).toBe(true)
    expect(result.created).not.toContain("package.json")
  })

  test("a missing package.json stays silent (the ordinary no-package case)", () => {
    const root = gitRepo()
    const result = ensureMaintenanceScaffold(root)
    expect(result.notes.some((note) => note.includes("package.json"))).toBe(false)
  })

  test("the boundary starter no-ops cleanly when it cannot infer a stack", () => {
    const root = scratch()
    ensureMaintenanceScaffold(root)
    const run = spawnSync(process.execPath, [join(root, "script/check-boundaries.mjs")], { cwd: root, encoding: "utf8" })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("detected stack: unknown")
  })

  // A starter that exits 0 on a real source stack reports a pass it never computed, so the
  // maintenance check command "passes" without evaluating app -> features -> shared.
  test("the boundary starter fails closed on a real source stack instead of passing vacuously", () => {
    const root = scratch()
    writeFileSync(join(root, "package.json"), "{}\n")
    mkdirSync(join(root, "src"), { recursive: true })
    ensureMaintenanceScaffold(root)
    const run = spawnSync(process.execPath, [join(root, "script/check-boundaries.mjs")], { cwd: root, encoding: "utf8" })
    expect(run.status).toBe(2)
    expect(run.stdout).toContain("detected stack: js")
    expect(run.stdout).toContain("app -> features -> shared")
    expect(run.stderr).toContain("NOT EVALUATED")
  })

  test("the boundary starter reports not applicable for a content/static site", () => {
    const root = scratch()
    writeFileSync(join(root, "index.html"), "<!doctype html>\n")
    mkdirSync(join(root, "content"), { recursive: true })
    // A tooling-only package.json must not drag a content site into the app-oriented JS guidance.
    writeFileSync(join(root, "package.json"), "{}\n")
    ensureMaintenanceScaffold(root)
    const run = spawnSync(process.execPath, [join(root, "script/check-boundaries.mjs")], { cwd: root, encoding: "utf8" })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("detected stack: content")
    expect(run.stdout).toContain("not applicable")
    expect(run.stdout).not.toContain("dependency-cruiser")
  })

  test("seeds the boundary check under script/ and not the look-alike scripts/", () => {
    const root = gitRepo()
    ensureMaintenanceScaffold(root)
    expect(readFileSync(join(root, "script/check-boundaries.mjs"), "utf8").length).toBeGreaterThan(0)
    expect(() => readFileSync(join(root, "scripts/check-boundaries.mjs"), "utf8")).toThrow()
  })

  test("repairs an AGENTS file with only the start marker", () => {
    const root = gitRepo()
    writeFileSync(join(root, "AGENTS.md"), `# Project rules\n${MAINTENANCE_START_MARKER}\n`)
    ensureMaintenanceScaffold(root)
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(agents).toContain("# Project rules")
    expect(agents.split(MAINTENANCE_START_MARKER).length - 1).toBe(1)
    expect(agents.split(MAINTENANCE_END_MARKER).length - 1).toBe(1)
  })

  test("repairs an AGENTS file with only the end marker", () => {
    const root = gitRepo()
    writeFileSync(join(root, "AGENTS.md"), `# Project rules\n${MAINTENANCE_END_MARKER}\n`)
    ensureMaintenanceScaffold(root)
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(agents).toContain("# Project rules")
    expect(agents.split(MAINTENANCE_START_MARKER).length - 1).toBe(1)
    expect(agents.split(MAINTENANCE_END_MARKER).length - 1).toBe(1)
  })

  test("repairs an AGENTS file whose markers are reversed or duplicated", () => {
    const root = gitRepo()
    writeFileSync(join(root, "AGENTS.md"), `# Project rules\n${MAINTENANCE_END_MARKER}\nmid\n${MAINTENANCE_START_MARKER}\n${MAINTENANCE_END_MARKER}\n`)
    const result = ensureMaintenanceScaffold(root)
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(agents).toContain("# Project rules")
    // Exactly one balanced pair survives, in order.
    expect(agents.split(MAINTENANCE_START_MARKER).length - 1).toBe(1)
    expect(agents.split(MAINTENANCE_END_MARKER).length - 1).toBe(1)
    expect(agents.indexOf(MAINTENANCE_START_MARKER)).toBeLessThan(agents.indexOf(MAINTENANCE_END_MARKER))
    expect(result.notes.some((note) => note.includes("repaired unbalanced"))).toBe(true)
  })
})

describe("startup integration", () => {
  /** A git fixture whose HEAD resolves to a real loose ref, so ensureGitBranch has a SHA to create branches at. */
  const gitRepoWithHead = (): string => {
    const root = gitRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"0".repeat(40)}\n`)
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    return root
  }

  test("a malformed coordinator config creates no dev branch (unknown is not the seeded default)", () => {
    const root = gitRepoWithHead()
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop", "coordinator", "config.json"), "{ not json")
    const startup = ensureStartupScaffold({ projectRoot: root })
    // Falling back to "dev" here created a branch the repository's real config never named.
    expect(startup.created).not.toContain(".git/refs/heads/dev")
    expect(() => readFileSync(join(root, ".git", "refs", "heads", "dev"), "utf8")).toThrow()
    expect(startup.notes.some((note) => note.includes("config.json") && note.includes("could not be read"))).toBe(true)
    expect(startup.notes.join(" ")).not.toContain('using "dev" branch')
  })

  test("a coordinator config with an invalid devBranch creates no dev branch", () => {
    const root = gitRepoWithHead()
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop", "coordinator", "config.json"), '{"devBranch":42}\n')
    const startup = ensureStartupScaffold({ projectRoot: root })
    expect(startup.created).not.toContain(".git/refs/heads/dev")
    expect(() => readFileSync(join(root, ".git", "refs", "heads", "dev"), "utf8")).toThrow()
    expect(startup.notes.some((note) => note.includes("config.json") && note.includes("has invalid shape"))).toBe(true)
  })

  test("a coordinator config naming a custom devBranch still creates that branch", () => {
    const root = gitRepoWithHead()
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop", "coordinator", "config.json"), '{"devBranch":"integration","worktreeDir":"worktree"}\n')
    const startup = ensureStartupScaffold({ projectRoot: root })
    expect(startup.created).toContain(".git/refs/heads/integration")
    expect(readFileSync(join(root, ".git", "refs", "heads", "integration"), "utf8").trim()).toBe("0".repeat(40))
  })

  test("a missing coordinator config is seeded and still creates the default dev branch", () => {
    const root = gitRepoWithHead()
    const startup = ensureStartupScaffold({ projectRoot: root })
    expect(startup.created).toContain(".goal-loop/coordinator/config.json")
    expect(startup.created).toContain(".git/refs/heads/dev")
  })

  test("git startup provisions the maintenance scaffold", () => {
    const root = gitRepo()
    const startup = ensureStartupScaffold({ projectRoot: root })
    for (const rel of SCAFFOLD_FILES) expect(startup.created).toContain(rel)
  })

  test("a fresh folder seeds the maintenance scaffold and becomes a git workspace first", () => {
    const root = scratch()
    const startup = ensureStartupScaffold({ projectRoot: root })
    // The workspace generator now initializes the repository and its first commit, so the
    // scaffold is no longer "non-git": the dev branch exists from the first run.
    expect(startup.notes.join(" ")).toContain("git: initialized repository")
    expect(startup.notes.join(" ")).not.toContain("not a git repository")
    for (const rel of SCAFFOLD_FILES) {
      expect(startup.created).toContain(rel)
      expect(readFileSync(join(root, rel), "utf8").length).toBeGreaterThan(0)
    }
  })
})
describe("performance flow rule in the scaffold", () => {
  test("CONVENTIONS rule 7 states the performance default and the AGENTS block names it", () => {
    const conventions = conventionsTemplate()
    expect(conventions).toContain("7. **Performance flow: favor the fastest, lightest shape that still meets the requirement.**")
    expect(conventions).toContain("one concern per folder")
    expect(maintenancePointerBlock("bun run check")).toContain("performance flow: fastest, lightest shape that still meets the requirement")
  })
})

describe("maintenancePointerBlock worktree guidance", () => {
  test("names the main checkout for a check script a linked worktree may not have", () => {
    const block = maintenancePointerBlock("node script/check-boundaries.mjs")
    expect(block).toContain("Check command: `node script/check-boundaries.mjs`")
    // script/ is often gitignored: the worktree copy is missing while the main checkout has it.
    expect(block).toContain("Run the check from the main checkout")
  })
})

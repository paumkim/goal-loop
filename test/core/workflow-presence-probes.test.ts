import { describe, expect, test } from "bun:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendGitignoreRules,
  ensureMaintenanceScaffold,
  ensureStartupScaffold,
  ensureWorkflowDocs,
} from "../../src/core/foundation/bootstrap.ts"

/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-presence-"))
  process.on("exit", () => rmSync(dir, { recursive: true }))
  return dir
}

/** A plain git repository with no stack markers. */
function gitRepo(): string {
  const dir = scratch()
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}

/**
 * A self-referential symlink: stat/read/write all fail with ELOOP (never ENOENT) on any uid,
 * unlike chmod fixtures, which root bypasses. `existsSync` reads it as absent — the exact
 * misclassification these tests pin: unknown presence must never be treated as "safe to write".
 */
function loopSymlink(path: string): void {
  symlinkSync(path, path)
}

describe("workflow scaffold presence probes", () => {
  test("ensureFile leaves a presence-unknown scaffold file unchanged instead of writing over it", () => {
    const root = gitRepo()
    loopSymlink(join(root, "GLOSSARY.md"))
    const result = ensureMaintenanceScaffold(root)
    expect(result.existing).toContain("GLOSSARY.md")
    expect(result.created).not.toContain("GLOSSARY.md")
    expect(lstatSync(join(root, "GLOSSARY.md")).isSymbolicLink()).toBe(true)
    // The rest of the scaffold still lands; one unknown file must not abort the pass.
    expect(result.created).toContain("CONVENTIONS.md")
  })

  test("an AGENTS.md whose presence cannot be proven absent is left unchanged with a trace", () => {
    const root = gitRepo()
    loopSymlink(join(root, "AGENTS.md"))
    const result = ensureMaintenanceScaffold(root)
    expect(result.existing).toContain("AGENTS.md")
    expect(result.created).not.toContain("AGENTS.md")
    expect(result.notes.some((note) => note.includes("AGENTS.md") && note.includes("could not be read"))).toBe(true)
    expect(lstatSync(join(root, "AGENTS.md")).isSymbolicLink()).toBe(true)
  })

  test("an unreadable-by-presence .gitignore is left unchanged and traced, not rewritten from empty", () => {
    const root = scratch()
    loopSymlink(join(root, ".gitignore"))
    const notes: string[] = []
    const result = appendGitignoreRules(root, ["worktree/"], notes)
    // Unknown presence is not proved absence, so `existed` stays true (the mirror.has precedent).
    expect(result).toEqual({ created: false, added: [], existed: true })
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(".gitignore")
    expect(notes[0]).toContain("left unchanged")
    expect(lstatSync(join(root, ".gitignore")).isSymbolicLink()).toBe(true)
  })

  test("a package.json whose presence is unknown reports failed with a trace, not silent missing", () => {
    const root = gitRepo()
    loopSymlink(join(root, "package.json"))
    const result = ensureMaintenanceScaffold(root)
    expect(result.notes.some((note) => note.includes("package.json") && note.includes("could not be read or updated"))).toBe(true)
    expect(result.created).not.toContain("package.json")
    expect(lstatSync(join(root, "package.json")).isSymbolicLink()).toBe(true)
  })

  test("ensureWorkflowDocs continues past a presence-unknown docs dir", () => {
    const root = gitRepo()
    loopSymlink(join(root, "docs"))
    const result = ensureWorkflowDocs(root)
    expect(result.created).toContain("SPEC.md")
    expect(result.existing).toContain("docs/")
    expect(result.created).toContain("MAINTAINER.md")
  })

  test("startup continues past a presence-unknown coordinator dir", () => {
    const root = gitRepo()
    // The vendored-bin marker makes hasCoordinatorMarker pass (the looped dir hides config/state);
    // the layout pass then meets the presence-unknown coordinator dir at ensureDir.
    mkdirSync(join(root, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(root, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    mkdirSync(join(root, ".term"), { recursive: true })
    loopSymlink(join(root, ".term", "coordinator"))
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.created).toContain("SPEC.md")
    expect(result.notes.some((note) => note.includes("startup scaffold failed"))).toBe(false)
    expect(existsSync(join(root, "worktree"))).toBe(true)
  })

  test("genuinely absent scaffold files are still created", () => {
    const root = gitRepo()
    const result = ensureMaintenanceScaffold(root)
    expect(result.created).toContain("GLOSSARY.md")
    expect(result.created).toContain("AGENTS.md")
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8").length).toBeGreaterThan(0)
  })
})

import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendGitignoreRules,
  ensureMaintenanceScaffold,
  ensureStartupScaffold,
  ensureWorkflowDocs,
} from "../../src/core/foundation/bootstrap.ts"
import { ensureGitRepoStartup, ensureRuntimeOnlyStartup } from "../../src/core/foundation/workflow.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-presence-"))
  scratchDirs.push(dir)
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
    // The AGENTS.md check command is chosen from the same unreadable file: that guess is
    // traced too, not presented as a proved absence of scripts.check.
    expect(result.notes.some((note) => note.includes("package.json") && note.includes("check command unknown"))).toBe(true)
    expect(result.created).not.toContain("package.json")
    expect(lstatSync(join(root, "package.json")).isSymbolicLink()).toBe(true)
  })

  test("a package.json with a present-but-unusable scripts.check traces it, never reads it as proved absent", () => {
    const cases: Array<[string, Record<string, unknown> | unknown[], string]> = [
      ["non-string check", { scripts: { check: 42 } }, "(42)"],
      ["array check", { scripts: { check: ["bun", "run", "check"] } }, '(["bun","run","check"])'],
      ["blank check", { scripts: { check: "   " } }, '("   ")'],
    ]
    for (const [label, body, shape] of cases) {
      const root = gitRepo()
      writeFileSync(join(root, "package.json"), JSON.stringify(body))
      const result = ensureMaintenanceScaffold(root)
      const traced = result.notes.some((note) => note.includes("package.json") && note.includes("scripts.check is not a usable command") && note.includes(shape) && note.includes("check command unknown"))
      expect(traced, label).toBe(true)
    }
    // A proved-absent scripts.check (no package.json at all) stays silent.
    const result = ensureMaintenanceScaffold(gitRepo())
    expect(result.notes.some((note) => note.includes("check command unknown"))).toBe(false)
  })

  test("a valid scripts.check reads as present and the AGENTS.md pointer names npm run check", () => {
    const root = gitRepo()
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { check: "bun run check" } }))
    const result = ensureMaintenanceScaffold(root)
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(agents).toContain("Check command: `npm run check`")
    expect(result.notes.some((note) => note.includes("check command unknown"))).toBe(false)
  })

  test("a lockfile names the package manager the AGENTS.md pointer runs the check script with", () => {
    const cases: Array<[string, string]> = [
      ["bun.lock", "bun"],
      ["bun.lockb", "bun"],
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
    ]
    for (const [lockfile, manager] of cases) {
      const root = gitRepo()
      writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { check: "node script/check-boundaries.mjs" } }))
      writeFileSync(join(root, lockfile), "")
      ensureMaintenanceScaffold(root)
      expect(readFileSync(join(root, "AGENTS.md"), "utf8"), lockfile).toContain(`Check command: \`${manager} run check\``)
    }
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
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    loopSymlink(join(root, ".goal-loop", "coordinator"))
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.created).toContain("SPEC.md")
    expect(result.notes.some((note) => note.includes("startup scaffold failed"))).toBe(false)
    expect(existsSync(join(root, "worktree"))).toBe(true)
  })

  test("a presence-unknown coordinator marker seeds the layout instead of skipping it silently", () => {
    const root = gitRepo()
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    loopSymlink(join(root, ".goal-loop/coordinator/config.json"))
    const result = ensureStartupScaffold({ projectRoot: root })
    // existsSync reads the looped config as no marker, so the layout (and its state.json)
    // was skipped with no trace although a marker path demonstrably exists.
    expect(result.created).toContain(".goal-loop/coordinator/state.json")
    expect(result.existing).toContain(".goal-loop/coordinator/config.json")
    expect(lstatSync(join(root, ".goal-loop/coordinator/config.json")).isSymbolicLink()).toBe(true)
  })

  test("an unreadable commondir does not create a stray dev ref in a worktree git dir", () => {
    const root = gitRepo()
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    mkdirSync(join(root, ".git/refs/heads"), { recursive: true })
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"0".repeat(40)}\n`)
    mkdirSync(join(root, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(root, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    loopSymlink(join(root, ".git", "commondir"))
    const result = ensureStartupScaffold({ projectRoot: root })
    // The commondir read failed for a reason other than absence: falling back to this
    // gitDir wrote a dev ref where a linked worktree's shared refs never look, while
    // reporting the branch created. No known-safe refs root means no write.
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
    expect(result.notes.some((note) => note.includes("created dev branch"))).toBe(false)
  })

  test("genuinely absent scaffold files are still created", () => {
    const root = gitRepo()
    const result = ensureMaintenanceScaffold(root)
    expect(result.created).toContain("GLOSSARY.md")
    expect(result.created).toContain("AGENTS.md")
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8").length).toBeGreaterThan(0)
  })
})

describe("workflow startup failure notes", () => {
  test("a plain directory is not a git repository: the git startup path says so instead of scaffolding", () => {
    const root = scratch()
    expect(ensureGitRepoStartup({ projectRoot: root })).toEqual({ created: [], existing: [], notes: ["not a git repository"] })
  })

  test("a failure inside the git startup pass is a note, never a throw", () => {
    const root = gitRepo()
    chmodSync(root, 0o500)
    try {
      const result = ensureGitRepoStartup({ projectRoot: root })
      expect(result.notes.some((note) => note.includes("startup scaffold error"))).toBe(true)
    } finally {
      chmodSync(root, 0o700)
    }
  })

  test("a failure inside the runtime-only startup pass is a note, never a throw", () => {
    // A file where the project root should be: every mkdir under it fails with ENOTDIR on any uid.
    const root = scratch()
    const file = join(root, "not-a-dir")
    writeFileSync(file, "x")
    const result = ensureRuntimeOnlyStartup({ projectRoot: file })
    expect(result.notes.some((note) => note.includes("runtime startup error"))).toBe(true)
  })

  test("a maintenance scaffold failure is traced and the rest of the docs blueprint still runs", () => {
    const root = gitRepo()
    // Pre-seed so the layout passes write nothing; only the removed GLOSSARY.md needs a write.
    ensureGitRepoStartup({ projectRoot: root })
    rmSync(join(root, "GLOSSARY.md"))
    chmodSync(root, 0o500)
    try {
      const result = ensureGitRepoStartup({ projectRoot: root })
      expect(result.notes.some((note) => note.includes("maintenance scaffold error"))).toBe(true)
    } finally {
      chmodSync(root, 0o700)
    }
  })
})

/**
 * Workspace refresh: an old workspace is brought up to the current scaffold templates
 * without clobbering user edits, and the opt-out keeps the create-if-missing behavior.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { ensureStartupScaffold } from "../../src/core/foundation/bootstrap.ts"
import { AGENTS_MAINTENANCE_MANIFEST_KEY, refreshWorkspaceScaffold, SCAFFOLD_BACKUP_REL, SCAFFOLD_MANIFEST_REL } from "../../src/core/foundation/workspace-refresh.ts"
import { migrateLegacyWorkspace } from "../../src/core/foundation/workspace-legacy-migration.ts"
import { ensureWorkspaceGeneration } from "../../src/core/foundation/workspace-template.ts"
import { conventionsTemplate, glossaryTemplate, ideasTemplate, MAINTENANCE_END_MARKER, MAINTENANCE_START_MARKER, maintenancePointerBlock } from "../../src/core/foundation/workflow.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-refresh-"))
  scratchDirs.push(dir)
  return dir
}
/** A plain git repository with no stack markers. */
function gitRepo(): string {
  const dir = scratch()
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}
const sha = (text: string): string => createHash("sha256").update(text).digest("hex")
const manifestPath = (root: string): string => join(root, SCAFFOLD_MANIFEST_REL)
function readManifest(root: string): { version: number; files: Record<string, string> } {
  return JSON.parse(readFileSync(manifestPath(root), "utf8"))
}
/** Set one manifest entry to the hash of an "old template" content and put that content on disk. */
function stageOldTemplate(root: string, rel: string, old: string): void {
  const manifest = readManifest(root)
  manifest.files[rel] = sha(old)
  writeFileSync(manifestPath(root), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(join(root, rel), old)
}
/** The AGENTS.md maintenance block on disk, markers included. */
function agentsBlock(root: string): string {
  const text = readFileSync(join(root, "AGENTS.md"), "utf8")
  const start = text.indexOf(MAINTENANCE_START_MARKER)
  const end = text.indexOf(MAINTENANCE_END_MARKER)
  if (start === -1 || end <= start) throw new Error("AGENTS.md has no balanced maintenance block")
  return text.slice(start, end + MAINTENANCE_END_MARKER.length)
}
/** Record the on-disk maintenance block as generator output, as an earlier startup would have. */
function stageAgentsBlockOrigin(root: string): void {
  const files = existsSync(manifestPath(root)) ? readManifest(root).files : {}
  files[AGENTS_MAINTENANCE_MANIFEST_KEY] = sha(agentsBlock(root))
  mkdirSync(join(root, ".goal-loop"), { recursive: true })
  writeFileSync(manifestPath(root), `${JSON.stringify({ version: 1, files }, null, 2)}\n`)
}
/** Backup directories written under `.goal-loop/scaffold-backup/`. */
function backups(root: string): string[] {
  const dir = join(root, SCAFFOLD_BACKUP_REL)
  return existsSync(dir) ? readdirSync(dir) : []
}

describe("workspace refresh", () => {
  test("a symlinked ancestor never redirects refresh reads, writes, backups or the manifest", () => {
    const root = gitRepo()
    const outside = scratch()
    symlinkSync(outside, join(root, ".goal-loop"))
    mkdirSync(join(outside, "linked"), { recursive: true })
    writeFileSync(join(outside, "linked", "Y.md"), "victim")
    symlinkSync(join(outside, "linked"), join(root, "linked"))
    const manifest = `${JSON.stringify({ version: 1, files: { "X.md": sha("old") } }, null, 2)}\n`
    writeFileSync(join(outside, "scaffold-manifest.json"), manifest)
    writeFileSync(join(root, "X.md"), "old")
    const result = refreshWorkspaceScaffold({
      projectRoot: root,
      entries: [
        { rel: "X.md", read: () => Buffer.from("new"), legacy: "refresh" },
        { rel: "linked/Y.md", read: () => Buffer.from("new"), legacy: "refresh" },
      ],
      checkCommand: "true",
    })
    // The contained root-level file still refreshes, so the guard is not a blanket refusal.
    expect(readFileSync(join(root, "X.md"), "utf8")).toBe("new")
    expect(result.kept).toContain("linked/Y.md")
    expect(readFileSync(join(outside, "linked", "Y.md"), "utf8")).toBe("victim")
    // The manifest write is refused instead of landing outside the project.
    expect(readFileSync(join(outside, "scaffold-manifest.json"), "utf8")).toBe(manifest)
    expect(result.notes.some((note) => note.includes(SCAFFOLD_MANIFEST_REL) && note.includes("not written"))).toBe(true)
  })

  test("a fresh workspace records every generated file and a second run changes nothing", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    const manifest = readManifest(root)
    expect(manifest.version).toBe(1)
    for (const rel of ["SPEC.md", "docs/README.md", "MAINTAINER.md", "GLOSSARY.md", "CONVENTIONS.md", "docs/adr/0001-vertical-slice-boundaries.md", "script/check-boundaries.mjs"]) {
      expect(Object.keys(manifest.files)).toContain(rel)
      expect(manifest.files[rel]).toBe(sha(readFileSync(join(root, rel), "utf8")))
    }
    const before = readFileSync(manifestPath(root), "utf8")
    const second = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(manifestPath(root), "utf8")).toBe(before)
    expect(second.notes.filter((note) => note.includes("updated to the current template"))).toEqual([])
  })

  test("an unmodified generated file is refreshed to the current template, with no backup", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    stageOldTemplate(root, "GLOSSARY.md", "# GLOSSARY\n\nan older generated template\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe(glossaryTemplate())
    expect(result.notes.some((note) => note === "GLOSSARY.md: updated to the current template")).toBe(true)
    expect(backups(root)).toEqual([])
    // The refreshed hash is recorded, so the next run is a no-op.
    expect(readManifest(root).files["GLOSSARY.md"]).toBe(sha(glossaryTemplate()))
    const before = readFileSync(manifestPath(root), "utf8")
    ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(manifestPath(root), "utf8")).toBe(before)
  })

  test("a user-edited file is kept and never backed up", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    writeFileSync(join(root, "GLOSSARY.md"), "# My Glossary\n\nmy terms\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# My Glossary\n\nmy terms\n")
    expect(backups(root)).toEqual([])
    expect(result.notes.some((note) => note.startsWith("GLOSSARY.md: updated"))).toBe(false)
  })

  test("a legacy workspace refreshes generated files after backing up the previous content", () => {
    const root = gitRepo()
    const old = "# GLOSSARY\n\nbefore the workspace update\n"
    writeFileSync(join(root, "GLOSSARY.md"), old)
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe(glossaryTemplate())
    const stamps = backups(root)
    expect(stamps).toHaveLength(1)
    expect(readFileSync(join(root, SCAFFOLD_BACKUP_REL, stamps[0] as string, "GLOSSARY.md"), "utf8")).toBe(old)
    expect(result.notes.some((note) => note.includes("GLOSSARY.md") && note.includes("backed up"))).toBe(true)
    expect(readManifest(root).files["GLOSSARY.md"]).toBe(sha(glossaryTemplate()))
  })

  test("a legacy SPEC.md stays adopted across startups: the project's own spec is never recorded as generator output", () => {
    const root = gitRepo()
    writeFileSync(join(root, "SPEC.md"), "# Existing spec\n\nreal project scope\n")
    ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe("# Existing spec\n\nreal project scope\n")
    expect(backups(root)).toEqual([])
    // Recording the adopted hash used to make the next run read the spec as an unedited
    // template and replace it with the starter.
    expect(readManifest(root).files["SPEC.md"]).toBeUndefined()
    const second = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe("# Existing spec\n\nreal project scope\n")
    expect(backups(root)).toEqual([])
    expect(second.notes.some((note) => note.includes("SPEC.md: updated"))).toBe(false)
  })

  test("a real boundary checker is kept when no manifest exists", () => {
    const root = gitRepo()
    const real = "#!/usr/bin/env node\n// project-owned boundary check\n"
    const checker = join(root, "script/check-boundaries.mjs")
    mkdirSync(join(root, "script"), { recursive: true })
    writeFileSync(checker, real)
    const startup = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(checker, "utf8")).toBe(real)
    expect(backups(root)).toEqual([])
    expect(startup.notes.some((note) => note.startsWith("script/check-boundaries.mjs: updated"))).toBe(false)
    expect(readManifest(root).files["script/check-boundaries.mjs"]).toBeUndefined()
  })

  test("a real boundary checker is kept when the manifest records its hash", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    const real = "#!/usr/bin/env node\n// project-owned boundary check\n"
    const checker = join(root, "script/check-boundaries.mjs")
    writeFileSync(checker, real)
    const manifest = readManifest(root)
    manifest.files["script/check-boundaries.mjs"] = sha(real)
    writeFileSync(manifestPath(root), `${JSON.stringify(manifest, null, 2)}\n`)
    const before = readFileSync(manifestPath(root), "utf8")
    const startup = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(checker, "utf8")).toBe(real)
    expect(backups(root)).toEqual([])
    expect(startup.notes.some((note) => note.startsWith("script/check-boundaries.mjs: updated"))).toBe(false)
    expect(readFileSync(manifestPath(root), "utf8")).toBe(before)
  })

  test("GOAL_LOOP_NO_WORKSPACE_UPDATE opts out: no refresh, no backup, no manifest", () => {
    const root = gitRepo()
    writeFileSync(join(root, "GLOSSARY.md"), "# Old glossary\n")
    const previous = process.env.GOAL_LOOP_NO_WORKSPACE_UPDATE
    process.env.GOAL_LOOP_NO_WORKSPACE_UPDATE = "1"
    try {
      const result = ensureStartupScaffold({ projectRoot: root })
      expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# Old glossary\n")
      expect(existsSync(manifestPath(root))).toBe(false)
      expect(backups(root)).toEqual([])
      expect(result.notes.join(" ")).toContain("GOAL_LOOP_NO_WORKSPACE_UPDATE")
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_NO_WORKSPACE_UPDATE
      else process.env.GOAL_LOOP_NO_WORKSPACE_UPDATE = previous
    }
  })

  test("the AGENTS.md maintenance block is refreshed in place when it is unedited generator output", () => {
    const root = gitRepo()
    writeFileSync(join(root, "AGENTS.md"), "# Mine\n\n<!-- goal-loop:maintenance:start -->\nold pointer\n<!-- goal-loop:maintenance:end -->\n\nTail.\n")
    stageAgentsBlockOrigin(root)
    ensureStartupScaffold({ projectRoot: root })
    const text = readFileSync(join(root, "AGENTS.md"), "utf8")
    expect(text.startsWith("# Mine\n\n")).toBe(true)
    expect(text.endsWith("\n\nTail.\n")).toBe(true)
    expect(text).toContain(maintenancePointerBlock("node script/check-boundaries.mjs"))
    expect(text).not.toContain("old pointer")
    expect(text.split("<!-- goal-loop:maintenance:start -->")).toHaveLength(2)
  })

  test("a project-edited AGENTS.md maintenance block is kept, never rewritten", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    const agents = join(root, "AGENTS.md")
    const text = readFileSync(agents, "utf8")
    const edited = text.replace("Read these before changing behavior:", "Read these before changing behavior (project additions below):\n- Keep the project's own pointer lines.")
    expect(edited).not.toBe(text)
    writeFileSync(agents, edited)
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(agents, "utf8")).toBe(edited)
    expect(result.notes.some((note) => note.includes("AGENTS.md: maintenance pointer refreshed"))).toBe(false)
  })

  test("an unrecorded AGENTS.md maintenance block is kept, not guessed as generator output", () => {
    const root = gitRepo()
    const block = "<!-- goal-loop:maintenance:start -->\nproject pointer\n<!-- goal-loop:maintenance:end -->"
    writeFileSync(join(root, "AGENTS.md"), `# Mine\n\n${block}\n`)
    ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain(block)
  })

  test("the refresh names the project's package manager in the AGENTS.md pointer", () => {
    const root = gitRepo()
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { check: "bun run check" } }))
    writeFileSync(join(root, "bun.lock"), "")
    writeFileSync(join(root, "AGENTS.md"), "# Mine\n\n<!-- goal-loop:maintenance:start -->\n- Check command: `npm run check`.\n<!-- goal-loop:maintenance:end -->\n")
    stageAgentsBlockOrigin(root)
    ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("Check command: `bun run check`")
  })

  test("a linked worktree is never refreshed: its tracked files belong to a lease branch", () => {
    const main = gitRepo()
    const gitDir = join(main, ".git", "worktrees", "lease")
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/wt/lease\n")
    writeFileSync(join(gitDir, "commondir"), "../..\n")
    const worktree = join(main, "worktree", "wt-lease")
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`)
    writeFileSync(join(worktree, "GLOSSARY.md"), "# Old glossary\n")
    ensureStartupScaffold({ projectRoot: worktree })
    expect(readFileSync(join(worktree, "GLOSSARY.md"), "utf8")).toBe("# Old glossary\n")
    expect(existsSync(manifestPath(worktree))).toBe(false)
    expect(backups(worktree)).toEqual([])
  })

  test("a malformed manifest is never read as empty: files stay unchanged with a trace", () => {
    const root = gitRepo()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    writeFileSync(manifestPath(root), "{ not json")
    writeFileSync(join(root, "GLOSSARY.md"), "# Old glossary\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# Old glossary\n")
    expect(backups(root)).toEqual([])
    expect(result.notes.some((note) => note.includes("scaffold-manifest.json") && note.includes("invalid shape"))).toBe(true)
  })

  test("a managed symlink is left unchanged, never written through", () => {
    const root = gitRepo()
    const target = join(root, "real-glossary.md")
    writeFileSync(target, "# Target\n")
    symlinkSync(target, join(root, "GLOSSARY.md"))
    ensureStartupScaffold({ projectRoot: root })
    expect(lstatSync(join(root, "GLOSSARY.md")).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, "utf8")).toBe("# Target\n")
  })

  test("an AGENTS.md symlink is left unchanged, never written through", () => {
    const root = gitRepo()
    const target = join(root, "real-agents.md")
    const original = "# Target\n\n<!-- goal-loop:maintenance:start -->\nold pointer\n<!-- goal-loop:maintenance:end -->\n"
    writeFileSync(target, original)
    symlinkSync(target, join(root, "AGENTS.md"))
    const result = refreshWorkspaceScaffold({
      projectRoot: root,
      entries: [],
      checkCommand: "npm run check",
    })
    expect(lstatSync(join(root, "AGENTS.md")).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, "utf8")).toBe(original)
    expect(result.notes.some((note) => note.includes("AGENTS.md") && note.includes("symlink"))).toBe(true)
  })

  test("an unreadable manifest is skipped, never read as empty: files stay unchanged", () => {
    const root = gitRepo()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    mkdirSync(manifestPath(root))
    writeFileSync(join(root, "GLOSSARY.md"), "# Old glossary\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# Old glossary\n")
    expect(backups(root)).toEqual([])
    expect(result.notes.some((note) => note.includes("scaffold-manifest.json") && note.includes("could not be read"))).toBe(true)
  })

  test("a manifest with the wrong version is an invalid shape, not an empty one", () => {
    const root = gitRepo()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    writeFileSync(manifestPath(root), JSON.stringify({ version: 2, files: {} }))
    writeFileSync(join(root, "GLOSSARY.md"), "# Old glossary\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# Old glossary\n")
    expect(backups(root)).toEqual([])
    expect(result.notes.some((note) => note.includes("scaffold-manifest.json") && note.includes("invalid shape"))).toBe(true)
  })

  test("a manifest whose file hashes are not strings is an invalid shape", () => {
    const root = gitRepo()
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    writeFileSync(manifestPath(root), JSON.stringify({ version: 1, files: { "GLOSSARY.md": 42 } }))
    writeFileSync(join(root, "GLOSSARY.md"), "# Old glossary\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe("# Old glossary\n")
    expect(backups(root)).toEqual([])
    expect(result.notes.some((note) => note.includes("scaffold-manifest.json") && note.includes("invalid shape"))).toBe(true)
  })

  test("a managed path that cannot be read is left unchanged with a trace", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    rmSync(join(root, "GLOSSARY.md"))
    mkdirSync(join(root, "GLOSSARY.md"))
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(lstatSync(join(root, "GLOSSARY.md")).isDirectory()).toBe(true)
    expect(result.notes.some((note) => note.includes("GLOSSARY.md: could not be read") && note.includes("left unchanged"))).toBe(true)
    expect(backups(root)).toEqual([])
  })

  test("an unreadable AGENTS.md pointer is left unchanged with a trace", () => {
    const root = gitRepo()
    mkdirSync(join(root, "AGENTS.md"))
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(lstatSync(join(root, "AGENTS.md")).isDirectory()).toBe(true)
    expect(result.notes.some((note) => note.includes("AGENTS.md: could not be read") && note.includes("left unchanged"))).toBe(true)
  })

  test("a failed backup leaves the previous content in place, never overwritten", () => {
    const root = gitRepo()
    const old = "# Old glossary\n"
    writeFileSync(join(root, "GLOSSARY.md"), old)
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    writeFileSync(join(root, SCAFFOLD_BACKUP_REL), "blocks the backup directory\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe(old)
    expect(result.notes.some((note) => note.includes("GLOSSARY.md: could not back up") && note.includes("left unchanged"))).toBe(true)
  })

  test("a managed entry whose current template cannot be read is left unchanged with a trace", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    const before = readFileSync(join(root, "GLOSSARY.md"), "utf8")
    const result = refreshWorkspaceScaffold({
      projectRoot: root,
      entries: [{
        rel: "GLOSSARY.md",
        read: () => {
          throw new Error("template source is gone")
        },
        legacy: "refresh",
      }],
      checkCommand: "npm run check",
    })
    expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe(before)
    expect(result.notes.some((note) => note.includes("GLOSSARY.md: current template could not be read") && note.includes("left unchanged"))).toBe(true)
  })

  test("a managed entry that cannot be inspected is left unchanged with a trace", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    // A self-referential symlink makes lstat fail with ELOOP (not an absence), whatever the user id.
    symlinkSync("loop", join(root, "loop"))
    const result = refreshWorkspaceScaffold({
      projectRoot: root,
      entries: [{ rel: "loop/file.md", read: () => Buffer.from("x"), legacy: "refresh" }],
      checkCommand: "npm run check",
    })
    expect(result.notes.some((note) => note.includes("loop/file.md: could not be inspected") && note.includes("left unchanged"))).toBe(true)
    expect(result.updated).toEqual([])
  })

  test("a read-only AGENTS.md pointer is left unchanged with a trace, and the rest of the refresh still runs", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    const agents = join(root, "AGENTS.md")
    const text = readFileSync(agents, "utf8")
    const start = text.indexOf("<!-- goal-loop:maintenance:start -->")
    const end = text.indexOf("<!-- goal-loop:maintenance:end -->")
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    writeFileSync(agents, `${text.slice(0, start)}<!-- goal-loop:maintenance:start -->\nstale pointer\n${text.slice(end)}`)
    stageAgentsBlockOrigin(root)
    stageOldTemplate(root, "GLOSSARY.md", "# GLOSSARY\n\nan older generated template\n")
    chmodSync(agents, 0o444)
    try {
      // Root ignores modes, so the unwritable fault cannot be staged there.
      let staged = false
      try { closeSync(openSync(agents, "a")) } catch { staged = true }
      if (!staged) return
      const result = ensureStartupScaffold({ projectRoot: root })
      expect(result.notes.some((note) => note.includes("AGENTS.md: could not be refreshed") && note.includes("left unchanged"))).toBe(true)
      // The pointer failure is one entry's note, not the end of the refresh.
      expect(result.notes.some((note) => note.includes("GLOSSARY.md: updated to the current template"))).toBe(true)
    } finally {
      chmodSync(agents, 0o600)
    }
  })

  test("a managed entry write failure is isolated and the rest of the refresh still runs", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    const old = "# GLOSSARY\n\nan older generated template\n"
    stageOldTemplate(root, "GLOSSARY.md", old)
    stageOldTemplate(root, "CONVENTIONS.md", "# CONVENTIONS\n\nan older generated template\n")
    const agents = join(root, "AGENTS.md")
    const text = readFileSync(agents, "utf8")
    const start = text.indexOf("<!-- goal-loop:maintenance:start -->")
    const end = text.indexOf("<!-- goal-loop:maintenance:end -->")
    writeFileSync(agents, `${text.slice(0, start)}<!-- goal-loop:maintenance:start -->\nstale pointer\n${text.slice(end)}`)
    stageAgentsBlockOrigin(root)
    chmodSync(join(root, "GLOSSARY.md"), 0o444)
    try {
      // Root ignores modes, so the unwritable fault cannot be staged there.
      let staged = false
      try { closeSync(openSync(join(root, "GLOSSARY.md"), "a")) } catch { staged = true }
      if (!staged) return
      const result = ensureStartupScaffold({ projectRoot: root })
      expect(result.notes.some((note) => note.includes("GLOSSARY.md: could not be refreshed") && note.includes("left unchanged"))).toBe(true)
      expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe(old)
      expect(readFileSync(join(root, "CONVENTIONS.md"), "utf8")).toBe(conventionsTemplate())
      expect(readFileSync(agents, "utf8")).toContain(maintenancePointerBlock("node script/check-boundaries.mjs"))
      const manifest = readManifest(root)
      expect(manifest.files["GLOSSARY.md"]).toBe(sha(old))
      expect(manifest.files["CONVENTIONS.md"]).toBe(sha(conventionsTemplate()))
    } finally {
      chmodSync(join(root, "GLOSSARY.md"), 0o600)
    }
  })

  test("a legacy entry write failure keeps its backup and does not record the failed hash", () => {
    const root = gitRepo()
    ensureStartupScaffold({ projectRoot: root })
    const old = "# GLOSSARY\n\nlegacy generated template\n"
    const manifest = readManifest(root)
    delete manifest.files["GLOSSARY.md"]
    writeFileSync(manifestPath(root), `${JSON.stringify(manifest, null, 2)}\n`)
    writeFileSync(join(root, "GLOSSARY.md"), old)
    stageOldTemplate(root, "CONVENTIONS.md", "# CONVENTIONS\n\nan older generated template\n")
    chmodSync(join(root, "GLOSSARY.md"), 0o444)
    try {
      let staged = false
      try { closeSync(openSync(join(root, "GLOSSARY.md"), "a")) } catch { staged = true }
      if (!staged) return
      const result = ensureStartupScaffold({ projectRoot: root })
      expect(result.notes.some((note) => note.includes("GLOSSARY.md: could not be refreshed") && note.includes("left unchanged"))).toBe(true)
      expect(readFileSync(join(root, "GLOSSARY.md"), "utf8")).toBe(old)
      const stamps = backups(root)
      expect(stamps).toHaveLength(1)
      expect(readFileSync(join(root, SCAFFOLD_BACKUP_REL, stamps[0] as string, "GLOSSARY.md"), "utf8")).toBe(old)
      const refreshed = readManifest(root)
      expect(refreshed.files["GLOSSARY.md"]).toBeUndefined()
      expect(refreshed.files["CONVENTIONS.md"]).toBe(sha(conventionsTemplate()))
    } finally {
      chmodSync(join(root, "GLOSSARY.md"), 0o600)
    }
  })

  test("a skill copy follows the plugin payload: unedited copies refresh to the new text", () => {
    const root = gitRepo()
    const plugin = scratch()
    const skill = join(plugin, ".agents", "skills", "demo", "SKILL.md")
    mkdirSync(join(skill, ".."), { recursive: true })
    writeFileSync(skill, "version one\n")
    ensureStartupScaffold({ projectRoot: root, pluginRoot: plugin })
    expect(readFileSync(join(root, ".agents/skills/demo/SKILL.md"), "utf8")).toBe("version one\n")
    writeFileSync(skill, "version two\n")
    ensureStartupScaffold({ projectRoot: root, pluginRoot: plugin })
    expect(readFileSync(join(root, ".agents/skills/demo/SKILL.md"), "utf8")).toBe("version two\n")
    expect(backups(root)).toEqual([])
  })
})
describe("legacy workspace migration", () => {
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

  test("generation reports preserved legacy paths without changing result shape", () => {
    const root = gitRepo()
    writeFileSync(join(root, "DESIGN.md"), "project-owned design\n")
    const generation = ensureWorkspaceGeneration(root, scratch())
    expect(generation.existing).toContain("DESIGN.md")
    expect(generation.notes.some((note) => note.includes("content differs"))).toBe(true)
    expect(Object.keys(generation).sort()).toEqual(["created", "existing", "notes"])
  })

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

  test("a crash after the backups resumes from the journaled state instead of re-inferring it", () => {
    const root = gitRepo()
    seedLegacy(root)
    // The crash window: originals backed up and journaled, but the commit marker never written.
    for (const rel of legacyPaths) {
      mkdirSync(dirname(join(root, backupDir, rel)), { recursive: true })
      writeFileSync(join(root, backupDir, rel), oldBytes(rel))
    }
    writeFileSync(join(root, marker), `backed-up\n${[...legacyPaths].sort().join("\n")}\n`)
    const migration = migrate(root)
    expect(migration.adopted).toEqual([...legacyPaths])
    expect(migration.notes.join(" ")).toContain("resumed legacy migration")
    expect(readFileSync(join(root, marker), "utf8")).toBe(`${[...legacyPaths].sort().join("\n")}\n`)
    expectOriginals(root)
  })

  test("a journal entry without a verified backup fails closed and commits nothing", () => {
    const root = gitRepo()
    seedLegacy(root)
    mkdirSync(dirname(join(root, backupDir, "DESIGN.md")), { recursive: true })
    writeFileSync(join(root, backupDir, "DESIGN.md"), "not the original\n")
    writeFileSync(join(root, marker), "backed-up\nDESIGN.md\n")
    const migration = migrate(root)
    expect(migration.adopted).toEqual([])
    expect(migration.notes.join(" ")).toContain("without a verified backup")
    expect(readFileSync(join(root, marker), "utf8")).toBe("backed-up\nDESIGN.md\n")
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


/**
 * A generated file committed out of sync with its template becomes perpetual uncommitted
 * dirt: every startup refresh rewrites it. Pin the repo's own copy to the template.
 */
describe("committed scaffold matches its templates", () => {
  const root = join(import.meta.dir, "..", "..")
  test("the committed IDEAS.md equals ideasTemplate()", () => {
    expect(readFileSync(join(root, "IDEAS.md"), "utf8")).toBe(ideasTemplate())
  })
})

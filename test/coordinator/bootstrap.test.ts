import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, closeSync, existsSync, lstatSync, mkdtempSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { finishBootstrapCommit } from "../../src/core/foundation/bootstrap-commit.ts"
import { ensureIntegrationBranch } from "../../src/core/foundation/integration-branch.ts"
import {
  appendGitignoreRules,
  docsReadmeTemplate,
  ensureGoalRuntimeLayout,
  ensureStartupScaffold,
  ensureWorkflowDocs,
  hasJq,
  maintainerTemplate,
  migrateLegacyTermDir,
  pluginRootFromMeta,
  resolveCoordinatorBin,
  specTemplate,
} from "../../src/core/foundation/bootstrap.ts"
import { RUNTIME_GITIGNORE_RULES } from "../../src/core/foundation/workflow.ts"
import { PROJECT_GITIGNORE_RULES } from "../../src/core/foundation/workspace-template.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
/** A throwaway directory that is removed when the test ends. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-bootstrap-"))
  scratchDirs.push(dir)
  return dir
}

/**
 * A self-referential symlink: stat/read fail with ELOOP (never ENOENT) on any uid.
 * `existsSync` reads it as absent — unknown presence must never count as proved absence.
 */
function loopSymlink(path: string): void {
  symlinkSync(path, path)
}

/** A plain git repository that does not ship the coordinator package. */
function plainRepo(): string {
  const dir = scratch()
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}

describe("resolveCoordinatorBin", () => {
  test("prefers the project binary and falls back to the plugin one", () => {
    const plugin = scratch()
    const project = scratch()
    mkdirSync(join(plugin, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(plugin, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    mkdirSync(join(project, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(project, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    // The project's own copy is the correct repo's binary; the plugin copy is shared by every
    // repo the plugin serves, so it must never win over a project-local one.
    expect(resolveCoordinatorBin(plugin, project)).toBe(join(project, "packages/coordinator/bin/coordinator"))
    expect(resolveCoordinatorBin(plugin, scratch())).toBe(join(plugin, "packages/coordinator/bin/coordinator"))
    expect(resolveCoordinatorBin(undefined, project)).toBe(join(project, "packages/coordinator/bin/coordinator"))
    expect(resolveCoordinatorBin(undefined, scratch())).toBeUndefined()
  })
  test("finds the plugin root from meta dirs", () => {
    const root = scratch()
    mkdirSync(join(root, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(root, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    mkdirSync(join(root, "src/core"), { recursive: true })
    expect(pluginRootFromMeta(join(root, "src/core"))).toBe(root)
    expect(pluginRootFromMeta(join(root, "src"))).toBe(root)
  })
  test("a presence-unknown coordinator binary still resolves instead of walking past its root", () => {
    const root = scratch()
    mkdirSync(join(root, "packages/coordinator/bin"), { recursive: true })
    loopSymlink(join(root, "packages/coordinator/bin/coordinator"))
    const metaDir = join(root, "src/core")
    mkdirSync(metaDir, { recursive: true })
    expect(resolveCoordinatorBin(root, undefined)).toBe(join(root, "packages/coordinator/bin/coordinator"))
    expect(pluginRootFromMeta(metaDir)).toBe(root)
  })
  test("no plugin checkout anywhere on the walk-up falls back to the meta dir's parent", () => {
    const metaDir = scratch()
    // The walk reaches the filesystem root, where dirname stops changing, and gives up.
    expect(pluginRootFromMeta(metaDir)).toBe(dirname(metaDir))
  })
})

describe("ensureIntegrationBranch", () => {
  test("a repository with no coordinator config gets the default dev branch at HEAD", () => {
    const root = plainRepo()
    const sha = "0".repeat(40)
    mkdirSync(join(root, ".git/refs/heads"), { recursive: true })
    writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git/refs/heads/main"), `${sha}\n`)
    const notes: string[] = []
    expect(ensureIntegrationBranch(root, notes)).toBe("dev")
    expect(readFileSync(join(root, ".git/refs/heads/dev"), "utf8").trim()).toBe(sha)
    expect(notes).toContain("git: created dev branch at HEAD")
  })
  test("an existing integration branch reports unknown and names the checkout handoff", () => {
    const root = plainRepo()
    const sha = "0".repeat(40)
    mkdirSync(join(root, ".git/refs/heads"), { recursive: true })
    writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git/refs/heads/main"), `${sha}\n`)
    writeFileSync(join(root, ".git/refs/heads/dev"), `${sha}\n`)
    const notes: string[] = []
    // Second startup: nothing left to create, so the return value must not claim creation.
    expect(ensureIntegrationBranch(root, notes)).toBe("unknown")
    expect(notes.join(" ")).toContain("the checkout stays on main (handoff: git checkout dev)")
    expect(notes.join(" ")).not.toContain("created dev branch")
  })
  test("a checkout already on the integration branch gets no handoff note", () => {
    const root = plainRepo()
    const sha = "0".repeat(40)
    mkdirSync(join(root, ".git/refs/heads"), { recursive: true })
    writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/dev\n")
    writeFileSync(join(root, ".git/refs/heads/dev"), `${sha}\n`)
    const notes: string[] = []
    expect(ensureIntegrationBranch(root, notes)).toBe("unknown")
    expect(notes).toEqual([])
  })
  test("an unreadable coordinator config creates no branch and reports undefined", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git/refs/heads"), { recursive: true })
    writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git/refs/heads/main"), `${"0".repeat(40)}\n`)
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), "{not json")
    const notes: string[] = []
    expect(ensureIntegrationBranch(root, notes)).toBeUndefined()
    expect(existsSync(join(root, ".git/refs/heads/dev"))).toBe(false)
  })
})

describe("ensureGoalRuntimeLayout", () => {
  test("creates .goal-loop and is idempotent", () => {
    const root = plainRepo()
    const first = ensureGoalRuntimeLayout(root)
    expect(first.created).toContain(".goal-loop")
    const second = ensureGoalRuntimeLayout(root)
    expect(second.existing).toContain(".goal-loop")
    expect(second.created).not.toContain(".goal-loop")
  })
})

describe("ensureWorkflowDocs", () => {
  test("seeds workflow docs/templates only when absent and never overwrites", () => {
    const root = plainRepo()
    const first = ensureWorkflowDocs(root)
    expect(first.created).toContain("SPEC.md")
    expect(first.created).toContain("docs/README.md")
    expect(first.created).toContain("MAINTAINER.md")
    expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe(specTemplate())
    expect(readFileSync(join(root, "docs/README.md"), "utf8")).toBe(docsReadmeTemplate())
    expect(readFileSync(join(root, "MAINTAINER.md"), "utf8")).toBe(maintainerTemplate())

    writeFileSync(join(root, "SPEC.md"), "# My SPEC\n")
    writeFileSync(join(root, "MAINTAINER.md"), "# Custom maintainer\n")
    writeFileSync(join(root, "docs/README.md"), "# Custom docs\n")
    const second = ensureWorkflowDocs(root)
    expect(second.existing).toContain("SPEC.md")
    expect(second.existing).toContain("MAINTAINER.md")
    expect(second.existing).toContain("docs/README.md")
    expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe("# My SPEC\n")
    expect(readFileSync(join(root, "MAINTAINER.md"), "utf8")).toBe("# Custom maintainer\n")
    expect(readFileSync(join(root, "docs/README.md"), "utf8")).toBe("# Custom docs\n")
  })
})

describe("appendGitignoreRules", () => {
  test("appends only missing rules and never removes existing ones", () => {
    const root = scratch()
    writeFileSync(join(root, ".gitignore"), "node_modules\nworktree/\n")
    const result = appendGitignoreRules(root, ["worktree/", ".goal-loop/", "node_modules"])
    expect(result.added).toEqual([".goal-loop/"])
    const content = readFileSync(join(root, ".gitignore"), "utf8")
    expect(content).toContain("node_modules")
    expect(content).toContain("worktree/")
    expect(content).toContain(".goal-loop/")
    const again = appendGitignoreRules(root, ["worktree/", ".goal-loop/", "node_modules"])
    expect(again.added).toEqual([])
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(content)
  })
  test("this repository's own .gitignore already covers every startup rule, so a plugin start never dirties the checkout", () => {
    // Missing startup rules are appended to the main checkout's tracked .gitignore, and
    // docs/parallel-work.md requires that checkout clean for merge-next: each append became
    // recurring merge-blocking dirt (stashed over and over). Committing the rules makes it a no-op here.
    const root = join(import.meta.dir, "..", "..")
    const lines = readFileSync(join(root, ".gitignore"), "utf8").split("\n").map((line) => line.trim())
    const wanted = [...RUNTIME_GITIGNORE_RULES, ...PROJECT_GITIGNORE_RULES]
    expect(wanted.filter((rule) => !lines.includes(rule))).toEqual([])
  })
  test("leaves an existing but unreadable .gitignore unchanged", () => {
    const root = scratch()
    const gitignorePath = join(root, ".gitignore")
    const original = "node_modules\ncustom-rule\n"
    writeFileSync(gitignorePath, original)
    chmodSync(gitignorePath, 0o200)
    try {
      let readable = true
      try {
        readFileSync(gitignorePath, "utf8")
      } catch {
        readable = false
      }
      // Root ignores file modes, so the unreadable fault cannot be staged there.
      if (!readable) {
        expect(appendGitignoreRules(root, ["worktree/"])).toEqual({ created: false, added: [], existed: true })
        chmodSync(gitignorePath, 0o600)
        expect(readFileSync(gitignorePath, "utf8")).toBe(original)
      }
    } finally {
      chmodSync(gitignorePath, 0o600)
    }
  })
  test("creates .gitignore when missing", () => {
    const root = scratch()
    const notes: string[] = []
    const result = appendGitignoreRules(root, ["worktree/"], notes)
    expect(result.created).toBe(true)
    // A missing .gitignore is the ordinary first-run case: created, never traced as a failure.
    expect(notes).toEqual([])
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("worktree/")
  })
  test("an unreadable .gitignore is left unchanged and traced in notes", () => {
    const root = scratch()
    // A directory where the file should be: the read fails with EISDIR even where root ignores modes.
    mkdirSync(join(root, ".gitignore"))
    const notes: string[] = []
    const result = appendGitignoreRules(root, ["worktree/"], notes)
    expect(result).toEqual({ created: false, added: [], existed: true })
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(".gitignore")
    expect(notes[0]).toContain("could not be read")
    expect(notes[0]).toContain("left unchanged")
  })
  test("a dangling .gitignore symlink is left in place, never written through", () => {
    const root = scratch()
    // The read is ENOENT, but the entry itself exists: writing would create the missing target.
    symlinkSync(join(root, "missing-target"), join(root, ".gitignore"))
    const notes: string[] = []
    const result = appendGitignoreRules(root, ["worktree/"], notes)
    expect(result).toEqual({ created: false, added: [], existed: true })
    expect(existsSync(join(root, "missing-target"))).toBe(false)
    expect(notes[0]).toContain("left unchanged")
  })
})

describe("ensureStartupScaffold", () => {
  test("a symlinked managed directory never redirects scaffold writes outside the project", () => {
    const root = plainRepo()
    const plugin = scratch()
    mkdirSync(join(plugin, ".agents/skills/a"), { recursive: true })
    writeFileSync(join(plugin, ".agents/skills/a/x.sh"), "#!/bin/sh\n")
    mkdirSync(join(plugin, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(plugin, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    const outsideSkills = scratch()
    const outsideDocs = scratch()
    const outsideState = scratch()
    symlinkSync(outsideSkills, join(root, ".agents"))
    symlinkSync(outsideDocs, join(root, "docs"))
    symlinkSync(outsideState, join(root, ".goal-loop"))
    const result = ensureStartupScaffold({ projectRoot: root, pluginRoot: plugin })
    // Nothing may be created through a link, not even the parent directories.
    expect(readdirSync(outsideSkills)).toEqual([])
    expect(readdirSync(outsideDocs)).toEqual([])
    expect(readdirSync(outsideState)).toEqual([])
    expect(result.notes.some((note) => note.includes("escapes the project root"))).toBe(true)
  })

  test("a seeding failure is one startup note, never a throw", () => {
    const root = plainRepo()
    const plugin = scratch()
    mkdirSync(join(plugin, ".agents/skills/a"), { recursive: true })
    writeFileSync(join(plugin, ".agents/skills/a/x.sh"), "#!/bin/sh\n")
    // A file where the skills seeder needs a directory: mkdir fails with ENOTDIR,
    // which is not the EEXIST race the seeder tolerates.
    writeFileSync(join(root, ".agents"), "not a directory")
    const result = ensureStartupScaffold({ projectRoot: root, pluginRoot: plugin })
    expect(result.notes.some((note) => note.includes("startup scaffold failed"))).toBe(true)
  })

  test("provisions full workflow scaffold including coordinator layout in a fresh git repo (idempotent, no overwrites)", () => {
    const root = plainRepo()
    const first = ensureStartupScaffold({ projectRoot: root })
    // Every git repo gets the coordinator backbone automatically: a fresh project must
    // not wait for a marker nobody would know to create before agents can work safely.
    expect(first.created).toContain(".goal-loop/coordinator/config.json")
    expect(first.created).toContain(".goal-loop/coordinator/state.json")
    expect(first.created).toContain("worktree")
    // `.goal-loop/` is the shared parent: the coordinator layout creates it implicitly
    // (listed via its coordinator child), so the runtime layout then finds it existing.
    expect(first.created).toContain(".goal-loop/coordinator")
    expect(first.existing).toContain(".goal-loop")
    expect(first.created).toContain("SPEC.md")
    expect(first.created).toContain("docs/README.md")
    expect(first.created).toContain("MAINTAINER.md")
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(".goal-loop/")

    // Custom content is never overwritten; gaps were already filled by the first run.
    writeFileSync(join(root, "SPEC.md"), "# Custom\n")
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"main","worktreeDir":"wt"}')
    const second = ensureStartupScaffold({ projectRoot: root })
    expect(second.created).toEqual([])
    expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe("# Custom\n")
    expect(JSON.parse(readFileSync(join(root, ".goal-loop/coordinator/config.json"), "utf8")).devBranch).toBe("main")

    const third = ensureStartupScaffold({ projectRoot: root })
    expect(third.created).toEqual([])
  })
  test("runtime gitignore rules keep the loop queue, handoff notes and scaffold manifest untracked", () => {
    // `.goal-loop/loop/` holds the durable queue and config (parent session id, goal text,
    // summaries) and `handoff-<session>.md` is a one-shot note the next context reads and
    // deletes: both are runtime state, never committed. This repo ignores the queue by hand.
    const root = plainRepo()
    ensureStartupScaffold({ projectRoot: root })
    const content = readFileSync(join(root, ".gitignore"), "utf8")
    expect(content).toContain(".goal-loop/loop/")
    expect(content).toContain(".goal-loop/handoff-*.md")
    // The workspace refresh rewrites the manifest hash on every refresh: runtime state like
    // the backup directory beside it, so a refreshed project stays clean.
    expect(content).toContain(".goal-loop/scaffold-manifest.json")
    expect(content).toContain(".goal-loop/scaffold-backup/")
    // Live lease/merge state is rewritten by every claim and merge: runtime data, never source.
    expect(content).toContain(".goal-loop/coordinator/state.json")
  })
  test("an existing .gitignore that gains rules is reported as existing, and the advancement ledger is ignored", () => {
    const root = plainRepo()
    writeFileSync(join(root, ".gitignore"), "node_modules\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    // `created` means the path itself appeared this run: a file that only gained lines is existing.
    expect(result.created).not.toContain(".gitignore")
    expect(result.existing).toContain(".gitignore")
    const content = readFileSync(join(root, ".gitignore"), "utf8")
    expect(content.startsWith("node_modules\n")).toBe(true)
    // The coordinator appends this ledger on every submit/merge: runtime data like state.json.
    expect(content).toContain(".goal-loop/coordinator/advancement.jsonl")
    expect(content).toContain(".goal-loop/coordinator/advancement.archive.jsonl")
    expect(content).toContain(".goal-loop/coordinator/advancement.jsonl.compact.tmp")
  })
  test("creates a dev branch at HEAD when missing, never touching the checked-out branch or main", () => {
    const root = plainRepo()
    const mainSha = "a".repeat(40)
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${mainSha}\n`)
    const result = ensureStartupScaffold({ projectRoot: root })
    const devRef = join(root, ".git", "refs", "heads", "dev")
    expect(existsSync(devRef)).toBe(true)
    expect(readFileSync(devRef, "utf8").trim()).toBe(mainSha)
    // main is untouched and the checkout stays on main; no rename, no switch.
    expect(readFileSync(join(root, ".git", "refs", "heads", "main"), "utf8").trim()).toBe(mainSha)
    expect(readFileSync(join(root, ".git", "HEAD"), "utf8").trim()).toBe("ref: refs/heads/main")
    expect(result.notes.some((n) => n.includes("created dev branch"))).toBe(true)
  })
  test("an existing dev branch is never overwritten", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    writeFileSync(join(root, ".git", "refs", "heads", "dev"), `${"b".repeat(40)}\n`)
    ensureStartupScaffold({ projectRoot: root })
    expect(readFileSync(join(root, ".git", "refs", "heads", "dev"), "utf8").trim()).toBe("b".repeat(40))
  })
  test("a devBranch that would escape the refs tree creates no ref", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    // `refs/heads/../../escape` would land inside `.git/escape`, outside the refs tree.
    writeFileSync(join(root, ".goal-loop", "coordinator", "config.json"), '{"devBranch":"../../escape"}\n')
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(existsSync(join(root, ".git", "escape"))).toBe(false)
    expect(existsSync(join(root, "escape"))).toBe(false)
    expect(result.notes.some((note) => note.includes("not a legal branch name"))).toBe(true)
  })
  test("a devBranch padded with whitespace creates no ref instead of a silently trimmed one", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    // The coordinator reads devBranch verbatim: a trimmed `dev` ref would leave it merging
    // into the padded branch name that does not exist.
    writeFileSync(join(root, ".goal-loop", "coordinator", "config.json"), '{"devBranch":" dev "}\n')
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
    expect(result.notes.some((note) => note.includes("surrounding whitespace"))).toBe(true)
  })
  test("HEAD is not a legal branch name: no ref is created for it", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    mkdirSync(join(root, ".goal-loop", "coordinator"), { recursive: true })
    // refs/heads/HEAD is a legal ref, but git's branch shorthand reserves HEAD: a checkout or
    // worktree of it resolves the revision, so the coordinator would never merge into it.
    writeFileSync(join(root, ".goal-loop", "coordinator", "config.json"), '{"devBranch":"HEAD"}\n')
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(existsSync(join(root, ".git", "refs", "heads", "HEAD"))).toBe(false)
    expect(result.notes.some((note) => note.includes("not a legal branch name"))).toBe(true)
  })
  test("a malformed coordinator config leaves a trace in notes and creates no dev branch", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), "{ not json")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes(".goal-loop/coordinator/config.json") && n.includes("could not be read"))).toBe(true)
    expect(readFileSync(join(root, ".goal-loop/coordinator/config.json"), "utf8")).toBe("{ not json")
    // The configured branch is unknown, so no default branch is created beside it.
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
  })
  test("a coordinator config with a non-object root leaves a trace in notes and creates no dev branch", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    // Parseable JSON that is not a config object previously took devBranch as absent and
    // created the default dev branch with no trace (null already threw into the catch).
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '["custom"]')
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes(".goal-loop/coordinator/config.json") && n.includes("has invalid shape"))).toBe(true)
    expect(readFileSync(join(root, ".goal-loop/coordinator/config.json"), "utf8")).toBe('["custom"]')
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
  })
  test("a wrong-shaped devBranch field leaves a trace in notes and creates no dev branch", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    // A non-string devBranch previously read as absent and created the default dev branch
    // instead of the configured one, with no trace.
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":42}')
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes(".goal-loop/coordinator/config.json") && n.includes("devBranch has invalid shape"))).toBe(true)
    expect(readFileSync(join(root, ".goal-loop/coordinator/config.json"), "utf8")).toBe('{"devBranch":42}')
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
  })
  test("an unreadable coordinator config leaves a trace in notes", () => {
    const root = plainRepo()
    // A directory where the config file should be: the read fails with EISDIR, not ENOENT.
    mkdirSync(join(root, ".goal-loop/coordinator/config.json"), { recursive: true })
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes(".goal-loop/coordinator/config.json") && n.includes("could not be read"))).toBe(true)
  })
  test("an unreadable .gitignore leaves a trace in startup notes and stays unchanged", () => {
    const root = plainRepo()
    // A directory where the file should be: the read fails with EISDIR even where root ignores modes.
    mkdirSync(join(root, ".gitignore"))
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes(".gitignore") && n.includes("could not be read") && n.includes("left unchanged"))).toBe(true)
    expect(result.existing).toContain(".gitignore")
    expect(result.created).not.toContain(".gitignore")
  })
  test("a missing coordinator config stays silent (the ordinary plain-repo case)", () => {
    const root = plainRepo()
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes(".goal-loop/coordinator/config.json"))).toBe(false)
  })
  test("an unreadable HEAD leaves a trace in notes and creates no dev branch", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"a".repeat(40)}\n`)
    // ELOOP on HEAD read: unknown HEAD, not a proved-empty repository.
    loopSymlink(join(root, ".git", "HEAD"))
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes("HEAD could not be read") && n.includes("creating none"))).toBe(true)
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
  })
  test("an unreadable commondir leaves a trace in notes and creates no dev branch", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), `${"a".repeat(40)}\n`)
    loopSymlink(join(root, ".git", "commondir"))
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes("commondir could not be read") && n.includes("not created"))).toBe(true)
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
  })
  test("an empty commondir in a worktrees gitdir leaves a trace in notes and creates no dev branch", () => {
    const main = plainRepo()
    const gitDir = join(main, ".git", "worktrees", "lease")
    mkdirSync(join(gitDir, "refs", "heads"), { recursive: true })
    writeFileSync(join(gitDir, "HEAD"), `${"a".repeat(40)}\n`)
    // A readable-but-empty commondir proves no shared refs root; writing the ref under the
    // worktree gitdir would strand it where git never lists it while notes claimed success.
    writeFileSync(join(gitDir, "commondir"), "")
    const worktree = join(main, "worktree")
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`)
    const scaffold = ensureStartupScaffold({ projectRoot: worktree })
    expect(scaffold.notes.some((n) => n.includes("commondir empty") && n.includes("not created"))).toBe(true)
    expect(existsSync(join(gitDir, "refs", "heads", "dev"))).toBe(false)
  })
  test("an unborn HEAD (proved no commits) stays silent: no HEAD note, no dev branch", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true })
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.some((n) => n.includes("HEAD could not be read"))).toBe(false)
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
  })
  test("a repository with no commits yet creates no dev branch", () => {
    const root = plainRepo() // empty `.git`, no HEAD target, no refs
    ensureStartupScaffold({ projectRoot: root })
    expect(existsSync(join(root, ".git", "refs", "heads", "dev"))).toBe(false)
  })
  test("a fresh folder becomes a git workspace: repository, first commit and dev branch before any agent starts", () => {
    const root = scratch()
    const result = ensureStartupScaffold({ projectRoot: root })
    // The auto workspace generator prepares the kitchen: a repo with HEAD, the integration
    // branch and the workplace layout, so coordinator worktrees work on the first claim.
    expect(result.notes.join(" ")).toContain("git: initialized repository")
    expect(result.notes.join(" ")).toContain("git: initial commit")
    expect(result.notes.join(" ")).toContain("git: created dev branch at HEAD")
    expect(existsSync(join(root, ".git"))).toBe(true)
    const log = spawnSync("git", ["-C", root, "log", "--oneline"], { encoding: "utf8" })
    expect(log.status).toBe(0)
    expect(log.stdout.trim().split("\n")).toHaveLength(1)
    expect(spawnSync("git", ["-C", root, "rev-parse", "--verify", "dev"], { encoding: "utf8" }).status).toBe(0)
    // The checkout finishes on the integration branch, not git's default one: the
    // coordinator expects its main checkout on dev and tracked-clean.
    expect(spawnSync("git", ["-C", root, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).stdout.trim()).toBe("dev")
    expect(spawnSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" }).stdout.trim()).toBe("")
    expect(result.created).toContain(".goal-loop/coordinator")
    // A brand-new project directory gets its paperwork immediately, not just runtime dirs.
    expect(result.created).toContain("SPEC.md")
    expect(result.created).toContain("docs/README.md")
    expect(result.created).toContain("MAINTAINER.md")
    expect(result.created).toContain("GLOSSARY.md")
    expect(result.created).toContain("CONVENTIONS.md")
    expect(result.created).toContain(".gitignore")
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(".goal-loop/")
    expect(result.created).toContain("worktree")
    expect(JSON.parse(readFileSync(join(root, ".goal-loop/coordinator/config.json"), "utf8"))).toEqual({ devBranch: "dev", worktreeDir: "worktree" })
    expect(JSON.parse(readFileSync(join(root, ".goal-loop/coordinator/state.json"), "utf8"))).toEqual({ version: 1, leases: {}, mergeLock: null })
  })
  test("a second startup in the same folder makes no second commit and creates nothing new", () => {
    const root = scratch()
    ensureStartupScaffold({ projectRoot: root })
    const before = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim()
    const second = ensureStartupScaffold({ projectRoot: root })
    expect(second.created).toEqual([])
    expect(second.notes.join(" ")).not.toContain("initial commit")
    expect(spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim()).toBe(before)
  })
  test("the bootstrap commit carries the files seeded after the initial commit", () => {
    const root = scratch()
    const plugin = scratch()
    mkdirSync(join(plugin, ".agents/skills/a"), { recursive: true })
    writeFileSync(join(plugin, ".agents/skills/a/x.sh"), "#!/bin/sh\n")
    mkdirSync(join(plugin, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(plugin, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    ensureStartupScaffold({ projectRoot: root, pluginRoot: plugin })
    // Skills and coordinator binaries are seeded after the early initial commit; without
    // the finishing commit they stayed untracked and coordinator doctor failed the checkout.
    const tracked = spawnSync("git", ["-C", root, "ls-files"], { encoding: "utf8" }).stdout
    expect(tracked).toContain(".agents/skills/a/x.sh")
    expect(tracked).toContain("packages/coordinator/bin/coordinator")
    expect(spawnSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" }).stdout.trim()).toBe("")
    expect(spawnSync("git", ["-C", root, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).stdout.trim()).toBe("dev")
  })
  test("finishing an already-finished bootstrap makes no second commit", () => {
    const root = scratch()
    ensureStartupScaffold({ projectRoot: root })
    const head = (): string => spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim()
    const before = head()
    expect(finishBootstrapCommit(root).notes).toEqual([])
    expect(head()).toBe(before)
  })
  test("GOAL_LOOP_NO_GIT_INIT keeps the runtime-only startup in a plain folder", () => {
    const root = scratch()
    const previous = process.env.GOAL_LOOP_NO_GIT_INIT
    process.env.GOAL_LOOP_NO_GIT_INIT = "1"
    try {
      const result = ensureStartupScaffold({ projectRoot: root })
      expect(result.notes.join(" ")).toContain("not a git repository")
      expect(result.notes.join(" ")).toContain("GOAL_LOOP_NO_GIT_INIT")
      expect(existsSync(join(root, ".git"))).toBe(false)
      // The docs blueprint and workplace are still seeded; only git waits for an opt-in.
      expect(result.created).toContain("SPEC.md")
      expect(result.created).toContain("worktree")
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_NO_GIT_INIT
      else process.env.GOAL_LOOP_NO_GIT_INIT = previous
    }
  })
  test("an existing repository with commits is never auto-committed", () => {
    const root = scratch()
    spawnSync("git", ["-C", root, "init", "--quiet"])
    writeFileSync(join(root, "kept.txt"), "kept\n")
    spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "add", "-A"])
    spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "user commit"])
    const before = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim()
    const branchOf = (): string => spawnSync("git", ["-C", root, "symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).stdout.trim()
    const branchBefore = branchOf()
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.notes.join(" ")).not.toContain("git: initial commit")
    expect(spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim()).toBe(before)
    // The pinned first-run contract for an existing repo: the integration ref exists, the
    // checkout stays where the user left it, and the second startup names the handoff.
    expect(existsSync(join(root, ".git/refs/heads/dev"))).toBe(true)
    expect(branchOf()).toBe(branchBefore)
    if (branchBefore !== "dev") expect(ensureStartupScaffold({ projectRoot: root }).notes.join(" ")).toContain("handoff: git checkout dev")
  })
  test("a presence-unknown .git still gets the git scaffold instead of non-git setup", () => {
    const root = scratch()
    loopSymlink(join(root, ".git"))
    const result = ensureStartupScaffold({ projectRoot: root })
    // existsSync(.git) is false for a loop, which silently degraded to the non-git path and
    // skipped every workflow doc the git scaffold exists to seed.
    expect(result.created).toContain("SPEC.md")
    expect(result.notes.join(" ")).not.toContain("not a git repository")
  })
  test("fills gaps in an existing setup without overwriting", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}')
    writeFileSync(join(root, "SPEC.md"), "# Existing\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.created).toContain(".goal-loop/coordinator/state.json")
    expect(result.created).toContain("worktree")
    expect(result.created).toContain("MAINTAINER.md")
    expect(result.existing).toContain(".goal-loop/coordinator/config.json")
    expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe("# Existing\n")
    expect(JSON.parse(readFileSync(join(root, ".goal-loop/coordinator/config.json"), "utf8"))).toEqual({ devBranch: "dev", worktreeDir: "worktree" })
  })
  test("seeds coordinator layout when only the vendored coordinator binary is present", () => {
    const root = plainRepo()
    mkdirSync(join(root, "packages/coordinator/bin"), { recursive: true })
    writeFileSync(join(root, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    expect(result.created).toContain(".goal-loop/coordinator/config.json")
    expect(result.created).toContain(".goal-loop/coordinator/state.json")
    expect(result.created).toContain("worktree")
  })
  test("seeds the shipped clean-code-habits skill from the plugin root, never overwriting", () => {
    const root = plainRepo()
    const pluginRoot = scratch()
    const skillDir = join(pluginRoot, ".agents/skills/clean-code-habits")
    mkdirSync(join(skillDir, "scripts"), { recursive: true })
    writeFileSync(join(skillDir, "SKILL.md"), "# shipped skill\n")
    writeFileSync(join(skillDir, "scripts/code-hygiene.sh"), "#!/bin/sh\necho clean\n")
    const first = ensureStartupScaffold({ projectRoot: root, pluginRoot })
    expect(first.created).toContain(".agents/skills/clean-code-habits/SKILL.md")
    expect(first.created).toContain(".agents/skills/clean-code-habits/scripts/code-hygiene.sh")
    const seeded = join(root, ".agents/skills/clean-code-habits/SKILL.md")
    writeFileSync(seeded, "# my edited skill\n")
    const second = ensureStartupScaffold({ projectRoot: root, pluginRoot })
    expect(second.created).not.toContain(".agents/skills/clean-code-habits/SKILL.md")
    expect(readFileSync(seeded, "utf8")).toBe("# my edited skill\n")
  })
  test("seeds the coordinator binary set into the project, executable, never overwriting a user edit", () => {
    const root = plainRepo()
    const pluginRoot = scratch()
    const binDir = join(pluginRoot, "packages/coordinator/bin")
    mkdirSync(binDir, { recursive: true })
    for (const name of ["coordinator", "merge-next.sh", "opencode-sessions.sh", "advancement-checklist"]) {
      writeFileSync(join(binDir, name), `#!/usr/bin/env bash\n# shipped ${name}\n`)
    }
    const first = ensureStartupScaffold({ projectRoot: root, pluginRoot })
    for (const name of ["coordinator", "merge-next.sh", "opencode-sessions.sh", "advancement-checklist"]) {
      const rel = `packages/coordinator/bin/${name}`
      expect(first.created).toContain(rel)
      expect(readFileSync(join(root, rel), "utf8")).toBe(`#!/usr/bin/env bash\n# shipped ${name}\n`)
      // The seeded entry point is executed directly (land re-execs the stub), so it needs the bit.
      expect(statSync(join(root, rel)).mode & 0o111).toBeGreaterThan(0)
    }
    // The project's own copy is what per-directory resolution finds first.
    expect(resolveCoordinatorBin(pluginRoot, root)).toBe(join(root, "packages/coordinator/bin/coordinator"))
    const seeded = join(root, "packages/coordinator/bin/coordinator")
    writeFileSync(seeded, "# my edited coordinator\n")
    const second = ensureStartupScaffold({ projectRoot: root, pluginRoot })
    expect(second.created).not.toContain("packages/coordinator/bin/coordinator")
    expect(readFileSync(seeded, "utf8")).toBe("# my edited coordinator\n")
  })
  test("seeds every skill directory from the plugin root, so a swapped skill ships without code changes", () => {
    const root = plainRepo()
    const pluginRoot = scratch()
    const house = join(pluginRoot, ".agents/skills/house-style")
    mkdirSync(join(house, "scripts"), { recursive: true })
    writeFileSync(join(house, "SKILL.md"), "# house style\n")
    writeFileSync(join(house, "scripts/house-check.sh"), "#!/bin/sh\nexit 0\n")
    const result = ensureStartupScaffold({ projectRoot: root, pluginRoot })
    expect(result.created).toContain(".agents/skills/house-style/SKILL.md")
    expect(result.created).toContain(".agents/skills/house-style/scripts/house-check.sh")
    expect(readFileSync(join(root, ".agents/skills/house-style/SKILL.md"), "utf8")).toBe("# house style\n")
  })
  test("copies a skill payload byte-for-byte, including binary assets", () => {
    const root = plainRepo()
    const pluginRoot = scratch()
    const dir = join(pluginRoot, ".agents/skills/binary-skill")
    mkdirSync(dir, { recursive: true })
    // Invalid UTF-8 on purpose: a text read/write round-trip would corrupt these bytes.
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0a])
    writeFileSync(join(dir, "icon.bin"), bytes)
    const result = ensureStartupScaffold({ projectRoot: root, pluginRoot })
    expect(result.created).toContain(".agents/skills/binary-skill/icon.bin")
    expect(readFileSync(join(root, ".agents/skills/binary-skill/icon.bin"))).toEqual(bytes)
  })
  test("a symlink inside a skill directory is skipped, never followed (a cycle would recurse forever)", () => {
    const root = plainRepo()
    const pluginRoot = scratch()
    const dir = join(pluginRoot, ".agents/skills/linked")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "# linked\n")
    symlinkSync(dir, join(dir, "self"))
    const result = ensureStartupScaffold({ projectRoot: root, pluginRoot })
    expect(result.created).toContain(".agents/skills/linked/SKILL.md")
    expect(result.notes.some((note) => note.includes("skipped symlink"))).toBe(true)
    expect(existsSync(join(root, ".agents/skills/linked/self"))).toBe(false)
  })
  test("a protected root (home) gets no scaffold and no files", () => {
    const home = scratch()
    const savedHome = process.env.HOME
    const savedOverride = process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    process.env.HOME = home
    delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    try {
      const result = ensureStartupScaffold({ projectRoot: home })
      expect(result.created).toEqual([])
      expect(result.notes.join(" ")).toContain("home directory")
      for (const leftover of [".goal-loop", "SPEC.md", "AGENTS.md", "GLOSSARY.md", ".gitignore"]) {
        expect(existsSync(join(home, leftover))).toBe(false)
      }
    } finally {
      process.env.HOME = savedHome
      if (savedOverride === undefined) delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
      else process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = savedOverride
    }
  })
  test("a project folder below home still bootstraps", () => {
    const home = scratch()
    const project = join(home, "my-project")
    mkdirSync(project)
    const savedHome = process.env.HOME
    const savedOverride = process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    process.env.HOME = home
    delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    try {
      const result = ensureStartupScaffold({ projectRoot: project })
      expect(result.created.length).toBeGreaterThan(0)
      expect(existsSync(join(project, "SPEC.md"))).toBe(true)
      expect(existsSync(join(home, "SPEC.md"))).toBe(false)
    } finally {
      process.env.HOME = savedHome
      if (savedOverride === undefined) delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
      else process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = savedOverride
    }
  })
  test("the explicit override lets a user bootstrap in home", () => {
    const home = scratch()
    const savedHome = process.env.HOME
    const savedOverride = process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    process.env.HOME = home
    process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = "1"
    try {
      const result = ensureStartupScaffold({ projectRoot: home })
      expect(result.created.length).toBeGreaterThan(0)
      expect(existsSync(join(home, "SPEC.md"))).toBe(true)
    } finally {
      process.env.HOME = savedHome
      if (savedOverride === undefined) delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
      else process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = savedOverride
    }
  })
})

describe("hasJq", () => {
  test("true when jq is on PATH, false when sh answers but jq is absent, unknown when sh cannot spawn", () => {
    const saved = process.env.PATH
    try {
      expect(hasJq()).toBe(true)
      // A PATH holding only sh: the probe runs and proves jq absent.
      const shPath = spawnSync("sh", ["-c", "command -v sh"], { encoding: "utf8" }).stdout.trim()
      const binOnly = scratch()
      symlinkSync(shPath, join(binOnly, "sh"))
      process.env.PATH = binOnly
      expect(hasJq()).toBe(false)
      // No sh at all: presence was never tested, so the answer is unknown, not "not found".
      // (PATH="" would not do: execvp falls back to the default search path and sh answers.)
      process.env.PATH = "/nonexistent-goal-loop-jq-test"
      expect(hasJq()).toBe("unknown")
    } finally {
      process.env.PATH = saved
    }
  })
})

describe("migrateLegacyTermDir (.term -> .goal-loop)", () => {
  test("moves the legacy layout and preserves migrated coordinator files over fresh defaults", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/coordinator"), { recursive: true })
    writeFileSync(join(root, ".term/coordinator/config.json"), '{"devBranch":"integration","worktreeDir":"wt"}\n')
    writeFileSync(join(root, ".term/coordinator/state.json"), '{"version":1,"leases":{"mig":{"status":"done"}},"mergeLock":null}\n')
    mkdirSync(join(root, ".term/goal-loop/diagnostics"), { recursive: true })
    writeFileSync(join(root, ".term/goal-loop/learnings.jsonl"), '{"lesson":"legacy"}\n')
    writeFileSync(join(root, ".term/goal-loop/diagnostics/d.json"), "{}\n")
    mkdirSync(join(root, ".term/loop"), { recursive: true })
    writeFileSync(join(root, ".term/loop/queue.jsonl"), "{}\n")
    writeFileSync(join(root, ".term/.gitignore"), "node_modules\n")
    const result = ensureStartupScaffold({ projectRoot: root })
    // Migrated files read as existing, never as fresh defaults seeded beside the legacy copies.
    expect(JSON.parse(readFileSync(join(root, ".goal-loop/coordinator/config.json"), "utf8")).devBranch).toBe("integration")
    expect(readFileSync(join(root, ".goal-loop/coordinator/state.json"), "utf8")).toContain('"mig"')
    expect(readFileSync(join(root, ".goal-loop/learnings.jsonl"), "utf8")).toContain("legacy")
    expect(existsSync(join(root, ".goal-loop/diagnostics/d.json"))).toBe(true)
    expect(existsSync(join(root, ".goal-loop/loop/queue.jsonl"))).toBe(true)
    expect(existsSync(join(root, ".term"))).toBe(false)
    expect(result.notes.some((n) => n.includes("migrated legacy .term/ layout"))).toBe(true)
    // Idempotent: a second pass finds nothing left to move.
    expect(migrateLegacyTermDir(root).moved).toEqual([])
  })

  test("a colliding destination is never overwritten; the legacy entry stays for a human", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/goal-loop/diagnostics"), { recursive: true })
    writeFileSync(join(root, ".term/goal-loop/learnings.jsonl"), "legacy\n")
    writeFileSync(join(root, ".term/goal-loop/diagnostics/d.json"), "{}\n")
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    writeFileSync(join(root, ".goal-loop/learnings.jsonl"), "current\n")
    const { moved } = migrateLegacyTermDir(root)
    expect(readFileSync(join(root, ".goal-loop/learnings.jsonl"), "utf8")).toBe("current\n")
    expect(readFileSync(join(root, ".term/goal-loop/learnings.jsonl"), "utf8")).toBe("legacy\n")
    // Non-colliding siblings still move, and the legacy root survives the collision.
    expect(moved).toContain(".goal-loop/diagnostics")
    expect(existsSync(join(root, ".goal-loop/diagnostics/d.json"))).toBe(true)
    expect(existsSync(join(root, ".term"))).toBe(true)
  })

  test("a fully merged legacy tree leaves no empty directories: the legacy root is removed", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/goal-loop/diagnostics"), { recursive: true })
    writeFileSync(join(root, ".term/goal-loop/diagnostics/d.json"), "{}\n")
    // An existing .goal-loop forces the merge branch instead of a whole-directory rename.
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    const { moved } = migrateLegacyTermDir(root)
    expect(moved).toContain(".goal-loop/diagnostics")
    // The merge emptied .term/goal-loop; keeping that shell would keep .term alive and
    // re-walked on every startup, and hide the completed migration from the caller.
    expect(existsSync(join(root, ".term"))).toBe(false)
    expect(migrateLegacyTermDir(root).moved).toEqual([])
  })

  test("an empty legacy loop dir no longer blocks the queue-dir repair", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/loop"), { recursive: true })
    mkdirSync(join(root, ".goal-loop/loop"), { recursive: true })
    const configPath = join(root, ".goal-loop/loop/config.json")
    writeFileSync(configPath, JSON.stringify({ dir: join(root, ".term/loop") }) + "\n")
    // The leftover empty dir is residue, not a collision a human must resolve: the config
    // still names a root the move removed, so the queue would be invisible.
    expect(migrateLegacyTermDir(root).repaired).toEqual([".goal-loop/loop/config.json"])
    expect(JSON.parse(readFileSync(configPath, "utf8")).dir).toBe(join(root, ".goal-loop/loop"))
    expect(existsSync(join(root, ".term"))).toBe(false)
  })

  test("rewrites a loop config whose recorded queue dir is the migrated .term/loop", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/loop"), { recursive: true })
    writeFileSync(join(root, ".term/loop/config.json"), JSON.stringify({ parent: "ses_x", dir: join(root, ".term/loop") }) + "\n")
    writeFileSync(join(root, ".term/loop/queue.jsonl"), "{}\n")
    const result = migrateLegacyTermDir(root)
    expect(result.moved).toContain(".goal-loop/loop")
    expect(result.repaired).toEqual([".goal-loop/loop/config.json"])
    const cfg = JSON.parse(readFileSync(join(root, ".goal-loop/loop/config.json"), "utf8"))
    // Only the invalidated path changes: the rest of the config is the loop's own state.
    expect(cfg).toEqual({ parent: "ses_x", dir: join(root, ".goal-loop/loop") })
  })

  test("repairs a stale loop dir on an already-migrated tree, never a deliberate one", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".goal-loop/loop"), { recursive: true })
    const configPath = join(root, ".goal-loop/loop/config.json")
    writeFileSync(configPath, JSON.stringify({ parent: "ses_x", dir: join(root, ".term/loop") }) + "\n")
    expect(migrateLegacyTermDir(root).repaired).toEqual([".goal-loop/loop/config.json"])
    expect(JSON.parse(readFileSync(configPath, "utf8")).dir).toBe(join(root, ".goal-loop/loop"))
    // Idempotent: the repaired config names the live root, so a second pass leaves it alone.
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    // A custom queue dir is a deliberate choice and stays exactly as recorded.
    writeFileSync(configPath, JSON.stringify({ parent: "ses_x", dir: join(root, "custom-queue") }) + "\n")
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    expect(JSON.parse(readFileSync(configPath, "utf8")).dir).toBe(join(root, "custom-queue"))
  })

  test("an unreadable project root is left untouched, never thrown", () => {
    const root = plainRepo()
    chmodSync(root, 0o600)
    try {
      // Root ignores modes, so the unreadable fault cannot be staged there.
      let staged = false
      try { lstatSync(join(root, ".term")) } catch (error) { staged = (error as NodeJS.ErrnoException).code !== "ENOENT" }
      if (!staged) return
      expect(migrateLegacyTermDir(root)).toEqual({ moved: [], repaired: [] })
    } finally {
      chmodSync(root, 0o700)
    }
  })

  test("an unreadable legacy entry is skipped, never moved", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term"), { recursive: true })
    writeFileSync(join(root, ".term/keep.txt"), "x")
    chmodSync(join(root, ".term"), 0o600)
    try {
      let staged = false
      try { lstatSync(join(root, ".term/keep.txt")) } catch (error) { staged = (error as NodeJS.ErrnoException).code !== "ENOENT" }
      if (!staged) return
      expect(migrateLegacyTermDir(root).moved).toEqual([])
    } finally {
      chmodSync(join(root, ".term"), 0o700)
    }
  })

  test("a destination whose presence cannot be read is skipped, never overwritten", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/coordinator"), { recursive: true })
    writeFileSync(join(root, ".term/coordinator/config.json"), "{}\n")
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    chmodSync(join(root, ".goal-loop"), 0o600)
    try {
      let staged = false
      try { lstatSync(join(root, ".goal-loop/coordinator")) } catch (error) { staged = (error as NodeJS.ErrnoException).code !== "ENOENT" }
      if (!staged) return
      expect(migrateLegacyTermDir(root).moved).toEqual([])
    } finally {
      chmodSync(join(root, ".goal-loop"), 0o700)
    }
  })

  test("an unreadable loop config is left alone, never rewritten", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".goal-loop/loop"), { recursive: true })
    const configPath = join(root, ".goal-loop/loop/config.json")
    writeFileSync(configPath, JSON.stringify({ parent: "ses_x", dir: join(root, ".term/loop") }) + "\n")
    chmodSync(configPath, 0o200)
    try {
      let staged = false
      try { readFileSync(configPath) } catch { staged = true }
      if (!staged) return
      expect(migrateLegacyTermDir(root).repaired).toEqual([])
    } finally {
      chmodSync(configPath, 0o600)
    }
  })

  test("keeps the recorded .term/loop dir while a colliding legacy loop dir survives", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/loop"), { recursive: true })
    mkdirSync(join(root, ".goal-loop/loop"), { recursive: true })
    writeFileSync(join(root, ".term/loop/config.json"), JSON.stringify({ parent: "ses_x", dir: join(root, ".term/loop") }) + "\n")
    writeFileSync(join(root, ".goal-loop/loop/config.json"), JSON.stringify({ parent: "ses_y", dir: join(root, ".term/loop") }) + "\n")
    // The file collision leaves the legacy loop dir (and its queue) in place for a human.
    expect(migrateLegacyTermDir(root).repaired).toEqual([])
    expect(JSON.parse(readFileSync(join(root, ".goal-loop/loop/config.json"), "utf8")).dir).toBe(join(root, ".term/loop"))
  })

  test("an unreadable legacy directory in a colliding merge is skipped, never thrown", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".term/loop"), { recursive: true })
    writeFileSync(join(root, ".term/loop/queue.jsonl"), "{}\n")
    mkdirSync(join(root, ".goal-loop/loop"), { recursive: true })
    chmodSync(join(root, ".term/loop"), 0o300)
    try {
      // Root ignores modes, so the unreadable fault cannot be staged there.
      let staged = false
      try { readdirSync(join(root, ".term/loop")) } catch { staged = true }
      if (!staged) return
      expect(() => migrateLegacyTermDir(root)).not.toThrow()
      // The merge gave up on the unreadable dir; neither side lost its bytes.
      expect(existsSync(join(root, ".term/loop/queue.jsonl"))).toBe(true)
    } finally {
      chmodSync(join(root, ".term/loop"), 0o700)
    }
  })

  test("a loop config that cannot be rewritten is left as-is with no repair reported", () => {
    const root = plainRepo()
    mkdirSync(join(root, ".goal-loop/loop"), { recursive: true })
    const configPath = join(root, ".goal-loop/loop/config.json")
    writeFileSync(configPath, JSON.stringify({ parent: "ses_x", dir: join(root, ".term/loop") }) + "\n")
    chmodSync(configPath, 0o444)
    try {
      // Readable but not writable: the repair must fail soft, not throw.
      let staged = false
      try { closeSync(openSync(configPath, "a")) } catch { staged = true }
      if (!staged) return
      expect(migrateLegacyTermDir(root).repaired).toEqual([])
      expect(JSON.parse(readFileSync(configPath, "utf8")).dir).toBe(join(root, ".term/loop"))
    } finally {
      chmodSync(configPath, 0o600)
    }
  })
})

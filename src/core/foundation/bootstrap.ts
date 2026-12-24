/**
 * Cold-start bootstrap for startup/workflow layout.
 *
 * On first bootstrap (and safely on subsequent runs), provisions an idempotent
 * workflow scaffold: coordinator/workplace layout, runtime dirs, workflow
 * docs/templates, and gitignore rules for runtime artifacts. A folder with no
 * repository is git-initialized by default, with a first commit and dev branch;
 * GOAL_LOOP_NO_GIT_INIT keeps the runtime-only path. Existing repositories are left
 * untouched. Everything is best effort and idempotent: existing files are never
 * overwritten, and failures are swallowed so plugin setup cannot crash.
 */
import { spawnSync } from "node:child_process"
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { errorSignature } from "../errors/index.ts"
import { finishBootstrapCommit } from "./bootstrap-commit.ts"
import { migrateLegacyTermDir } from "./legacy-term-migration.ts"
import { presentOrUnknown } from "./presence.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"
import { PROTECTED_ROOT_OVERRIDE_ENV, protectedRootBlocked } from "./protected-root.ts"
import { refreshWorkspaceScaffold, type ManagedFile } from "./workspace-refresh.ts"
import { ensureGitRepoStartup, ensureRuntimeOnlyStartup, maintenanceCheckCommand, scaffoldManagedFiles, type WorkflowLayoutResult } from "./workflow.ts"
import { ensureWorkspaceRepository } from "./workspace-init.ts"

/**
 * The plugin root from the directory the plugin module lives in.
 *
 * Walks up at most 5 levels looking for `packages/coordinator/bin/coordinator`
 * and returns the first directory that contains it.
 */
export function pluginRootFromMeta(metaDir: string): string {
  let dir = resolve(metaDir)
  for (let i = 0; i < 5; i++) {
    if (presentOrUnknown(join(dir, "packages", "coordinator", "bin", "coordinator"))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return resolve(metaDir, "..")
}

/**
 * Where the coordinator binary lives: the project checkout first, then the plugin checkout
 * (shared by every repo the plugin serves, so it must not win over this repo's own copy).
 * Returns an absolute path or `undefined` when neither location has the binary.
 */
export function resolveCoordinatorBin(pluginRoot: string | undefined, projectRoot: string | undefined): string | undefined {
  const candidates: string[] = []
  if (projectRoot) candidates.push(join(projectRoot, "packages", "coordinator", "bin", "coordinator"))
  if (pluginRoot) candidates.push(join(pluginRoot, "packages", "coordinator", "bin", "coordinator"))
  for (const candidate of candidates) {
    if (presentOrUnknown(candidate)) return resolve(candidate)
  }
  return undefined
}

/**
 * Whether `jq` is on PATH: `true`/`false` when `sh` answered (exit 0 / 1), `"unknown"` when the
 * probe itself could not run (no `sh` to spawn, signalled death) — never folded into "jq not
 * found". Never throws.
 */
let jqProbe: { path: string; result: boolean | "unknown" } | undefined

export function hasJq(): boolean | "unknown" {
  // The probe spawns `sh` synchronously, and the result is used for one warn line per plugin load.
  // Cached per PATH value: a different PATH (or a test mutating it) probes fresh, while a reload in
  // the same process pays nothing. Installing jq mid-process is picked up when PATH changes; until
  // then the worst case is one stale warning.
  const path = process.env.PATH ?? ""
  if (jqProbe?.path === path) return jqProbe.result
  const result = probeJq()
  jqProbe = { path, result }
  return result
}

function probeJq(): boolean | "unknown" {
  try {
    const result = spawnSync("sh", ["-c", "command -v jq"], { stdio: "ignore" })
    if (result.error || result.status === null) return "unknown"
    if (result.status === 0) return true
    return result.status === 1 ? false : "unknown"
  } catch {
    return "unknown"
  }
}

interface StartupScaffoldOptions {
  readonly projectRoot: string
  /** Absolute plugin root, if known; the clean-code-habits skill seeds from here. */
  readonly pluginRoot?: string
  readonly readOnly?: boolean // probe mode: seed nothing, migrate nothing
}

interface SkillFile {
  /** Path relative to the project root, `/`-separated. */
  readonly rel: string
  /** Absolute source path in the plugin checkout. */
  readonly source: string
}

/**
 * Every regular file under the plugin checkout's `.agents/skills/`, sorted, as project-relative
 * entries. A symlink is never followed (a link cycle would recurse forever): it is skipped with a
 * note. No plugin root or no skills dir means nothing to walk.
 */
function walkSkillFiles(pluginRoot: string | undefined): { files: SkillFile[]; notes: string[] } {
  const files: SkillFile[] = []
  const notes: string[] = []
  if (!pluginRoot) return { files, notes }
  const sourceRoot = join(pluginRoot, ".agents", "skills")
  if (!presentOrUnknown(sourceRoot)) return { files, notes }
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      const entry = lstatSync(full)
      if (entry.isSymbolicLink()) {
        notes.push(`.agents/skills/${rel}: skipped symlink; skill payload copies regular files only`)
        continue
      }
      if (entry.isDirectory()) walk(full, rel)
      else files.push({ rel: `.agents/skills/${rel}`, source: full })
    }
  }
  walk(sourceRoot, "")
  return { files, notes }
}

/**
 * Seed every skill under the plugin checkout's `.agents/skills/` into the project,
 * create-if-missing only, so the cleancode gate stays reproducible on a clean machine:
 * the shipped plugin carries its skills and the checklist finds the configured
 * hygiene script. Swapping one is dropping a directory in the plugin root (or editing
 * the seeded copy) plus pointing the coordinator's `cleancode` config at it; a user's
 * edited copy always wins (the workspace refresh refreshes only unedited copies).
 * No plugin root -> silent skip (direct unit calls); no skills dir -> traced note.
 * Files are copied byte-for-byte (a skill may carry a binary asset), directory entries
 * are visited in sorted order, and a symlink is never followed (a link cycle would
 * recurse forever): it is skipped with a note.
 */
const seedSkills = (projectRoot: string, pluginRoot: string | undefined): { created: string[]; existing: string[]; notes: string[] } => {
  const created: string[] = []
  const existing: string[] = []
  const notes: string[] = []
  if (!pluginRoot) return { created, existing, notes }
  if (!presentOrUnknown(join(pluginRoot, ".agents", "skills"))) {
    notes.push(`no skills found under plugin root ${pluginRoot}; skill payload not seeded`)
    return { created, existing, notes }
  }
  const walked = walkSkillFiles(pluginRoot)
  notes.push(...walked.notes)
  const seeded = seedFileList(projectRoot, walked.files, (rel) => rel.endsWith(".sh"), notes)
  return { created: seeded.created, existing: seeded.existing, notes }
}

/** Copy a file list into the project, create-if-missing only: an existing destination always
 *  wins (a user edit is never overwritten), a concurrent creator reads as existing, and
 *  `executable` paths get the execute bit best-effort. */
function seedFileList(projectRoot: string, files: readonly SkillFile[], executable: (rel: string) => boolean, notes: string[] = []): { created: string[]; existing: string[] } {
  const created: string[] = []
  const existing: string[] = []
  for (const file of files) {
    const dest = join(projectRoot, file.rel)
    // A symlinked ancestor (for example a committed `.agents` link) would make this
    // write land outside the project. Containment is checked before mkdir, so no
    // directory is created through the link either.
    const containmentError = workspaceContainmentError(projectRoot, [dest])
    if (containmentError !== undefined) {
      notes.push(`${file.rel}: ${containmentError}; left untouched`)
      continue
    }
    if (presentOrUnknown(dest)) {
      existing.push(file.rel)
      continue
    }
    mkdirSync(dirname(dest), { recursive: true })
    try {
      writeFileSync(dest, readFileSync(file.source), { flag: "wx" })
      created.push(file.rel)
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "EEXIST") existing.push(file.rel)
      else throw error
    }
    if (executable(file.rel)) {
      try {
        chmodSync(dest, 0o755)
      } catch {
        // Best effort: every caller invokes via bash or repairs the bit; never fail startup.
      }
    }
  }
  return { created, existing }
}

/** The coordinator binary set seeded into every scaffolded project: the entry point agents run,
 *  the two libraries it sources, and the advancement checklist merge-next runs. Explicit, so a
 *  new plugin bin file is seeded only when someone names it here. */
const COORDINATOR_BIN_FILES = ["coordinator", "merge-next.sh", "opencode-sessions.sh", "advancement-checklist"] as const

function coordinatorBinFiles(pluginRoot: string | undefined): SkillFile[] {
  if (!pluginRoot) return []
  return COORDINATOR_BIN_FILES.filter((name) => presentOrUnknown(join(pluginRoot, "packages/coordinator/bin", name))).map((name) => ({
    rel: `packages/coordinator/bin/${name}`,
    source: join(pluginRoot, "packages/coordinator/bin", name),
  }))
}

/**
 * Seed the coordinator binaries at the path every consumer already looks for, so the repo is
 * self-contained and prompts never name the plugin checkout. Create-if-missing, like the
 * skills; serving the plugin's own repo reads dest === source as existing, a no-op.
 */
const seedCoordinatorBin = (projectRoot: string, pluginRoot: string | undefined): { created: string[]; existing: string[]; notes: string[] } => {
  const notes: string[] = []
  if (!pluginRoot) return { created: [], existing: [], notes }
  const files = coordinatorBinFiles(pluginRoot)
  if (files.length < COORDINATOR_BIN_FILES.length) notes.push("coordinator binary set incomplete under the plugin root; project coordinator not fully seeded")
  const seeded = seedFileList(projectRoot, files, () => true, notes)
  return { created: seeded.created, existing: seeded.existing, notes }
}

/** The shipped skills as refresh-managed files: a plugin update brings the new skill text. */
function skillManagedFiles(pluginRoot: string | undefined): ManagedFile[] {
  return walkSkillFiles(pluginRoot).files.map((file) => ({
    rel: file.rel,
    read: () => readFileSync(file.source),
    legacy: "refresh" as const,
  }))
}

/** The seeded coordinator binaries as refresh-managed files: a plugin update brings the new
 *  coordinator to every scaffolded repo whose copy is still unedited. */
function coordinatorBinManagedFiles(pluginRoot: string | undefined): ManagedFile[] {
  return coordinatorBinFiles(pluginRoot).map((file) => ({
    rel: file.rel,
    read: () => readFileSync(file.source),
    legacy: "refresh" as const,
  }))
}

/**
 * Full startup scaffold for plugin bootstrap. Provisions the coordinator workplace
 * layout, runtime dirs, workflow docs/templates (SPEC.md, docs/README.md, MAINTAINER.md),
 * and missing gitignore rules for runtime artifacts. A folder with no repository is
 * git-initialized by default, with a first commit and dev branch; GOAL_LOOP_NO_GIT_INIT
 * keeps the runtime-only startup with a clear note. Always idempotent, never overwrites,
 * never throws. A protected root (filesystem root, home, home's ancestors) gets nothing
 * but a note.
 */
export function ensureStartupScaffold(options: StartupScaffoldOptions): WorkflowLayoutResult {
  const { projectRoot, pluginRoot, readOnly } = options
  if (readOnly) return { created: [], existing: [], notes: ["skipped startup scaffold: probe mode is read-only"] }
  // The filesystem root, home and home's ancestors are not project folders: leave no
  // scaffold garbage there (and never migrate or seed anything into them).
  const blocked = protectedRootBlocked(projectRoot)
  if (blocked) {
    return {
      created: [],
      existing: [],
      notes: [`skipped startup scaffold: ${resolve(projectRoot)} is the ${blocked}; run goal-loop from a project folder (set ${PROTECTED_ROOT_OVERRIDE_ENV}=1 to override)`],
    }
  }
  try {
    // A presence-unknown `.git` (ELOOP/EACCES) still takes the git path: every write below
    // is tri-state/`wx`-guarded, while runtime-only would skip the whole workflow scaffold.
    // Migrate a legacy `.term/` layout before seeding anything new, so migrated
    // coordinator files read as existing, never shadowed by fresh defaults.
    const migrated = migrateLegacyTermDir(projectRoot)
    // A fresh project folder becomes a git workspace before any agent starts: the
    // repository, its first commit and the integration branch are the base the
    // coordinator's worktrees need. An existing repository (or an enclosing one) is
    // left untouched, and GOAL_LOOP_NO_GIT_INIT keeps the runtime-only startup.
    const repository = ensureWorkspaceRepository(projectRoot)
    // One resolved state drives the branch: re-probing `.git` here let the probe and the
    // result disagree (an enclosing repository read as local, or presence past an error).
    const localRepository = repository.kind === "local-repository" || repository.kind === "initialized"
    const base = localRepository
      ? ensureGitRepoStartup({ projectRoot, pluginRoot, initialCommit: repository.kind === "initialized" })
      : ensureRuntimeOnlyStartup({ projectRoot, pluginRoot })
    const result: WorkflowLayoutResult = {
      created: [...base.created],
      existing: [...base.existing, ...migrated.moved],
      notes: [...repository.notes, ...base.notes, ...(migrated.moved.length > 0 ? [`migrated legacy .term/ layout to .goal-loop/: ${migrated.moved.join(", ")}`] : [])],
    }
    // The loop config's recorded queue dir is operational state, not history: name the rewrite.
    if (migrated.repaired.length > 0) result.notes.push(`repaired legacy .term/ path in ${migrated.repaired.join(", ")}`)
    const skills = seedSkills(projectRoot, pluginRoot)
    result.created.push(...skills.created)
    result.existing.push(...skills.existing)
    result.notes.push(...skills.notes)
    const coordinatorBin = seedCoordinatorBin(projectRoot, pluginRoot)
    result.created.push(...coordinatorBin.created)
    result.existing.push(...coordinatorBin.existing)
    result.notes.push(...coordinatorBin.notes)
    // Bring a workspace seeded by an older goal-loop up to the current templates. Only
    // unedited generated files are refreshed; user edits and the main project documents
    // are kept, and GOAL_LOOP_NO_WORKSPACE_UPDATE opts out. Best effort: a failed refresh
    // never blocks the rest of the scaffold.
    try {
      const refresh = refreshWorkspaceScaffold({
        projectRoot,
        entries: [...scaffoldManagedFiles(), ...skillManagedFiles(pluginRoot), ...coordinatorBinManagedFiles(pluginRoot)],
        checkCommand: maintenanceCheckCommand(projectRoot),
      })
      result.notes.push(...refresh.notes)
    } catch (error) {
      result.notes.push(`workspace refresh failed: ${errorSignature(error)}`)
    }
    // A repository this run created is ours to finish: move the checkout to the
    // integration branch and commit the files seeded after the early initial commit, so
    // the coordinator's main checkout is ready and tracked-clean on the first startup.
    if (repository.kind === "initialized") result.notes.push(...finishBootstrapCommit(projectRoot).notes)
    return result
  } catch (error) {
    return { created: [], existing: [], notes: [`startup scaffold failed: ${errorSignature(error)}`] }
  }
}

// Re-export workflow helpers for direct use/tests.
export {
  adrVerticalSliceTemplate,
  appendGitignoreRules,
  boundaryCheckTemplate,
  conventionsTemplate,
  docsReadmeTemplate,
  ensureGoalRuntimeLayout,
  ensureMaintenanceScaffold,
  ensureWorkflowDocs,
  glossaryTemplate,
  maintainerTemplate,
  migrateLegacyTermDir,
  specTemplate,
} from "./workflow.ts"

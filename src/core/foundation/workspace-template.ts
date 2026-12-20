/**
 * Workspace shape generation.
 *
 * A project's layout is data, not code: a plain directory tree under
 * `.goal-loop/workspace-template/` is walked and materialized create-if-missing. There is
 * no manifest, no condition language and no per-stack branch -- the tree is the blueprint
 * -- so the same generator serves a monorepo, a Python package or a docs-only project.
 * No industry-specific files are generated unless the project records them in its template.
 *
 * The same pass keeps a workspace safe to commit and honest about git state: it appends
 * the project .gitignore rules every workspace wants (dependency trees, local env files)
 * and names an unborn HEAD, whose missing first commit is why no dev branch or worktree
 * exists yet. Everything is best effort and idempotent: existing content always wins.
 */
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { findRepository, headShaState } from "../coordinator/git.ts"
import { pathPresence, presentOrUnknown } from "./presence.ts"
import { migrateLegacyWorkspace } from "./workspace-legacy-migration.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"
import { appendGitignoreRules } from "./workflow.ts"

/** Project-local template; its files always win over an optional caller-supplied template. */
export const WORKSPACE_TEMPLATE_REL = ".goal-loop/workspace-template"
/** Optional caller-supplied template; goal-loop ships no default template. */
export const PLUGIN_WORKSPACE_TEMPLATE_REL = ".agents/workspace-template"
/**
 * A `.gitkeep` entry marks a template directory. Git does not track an empty directory, so the
 * keeper is how the blueprint records one; it materializes the directory and is itself never
 * copied into the project.
 */
export const TEMPLATE_KEEPER_FILE = ".gitkeep"

/**
 * Universal .gitignore rules for a fresh workspace: a dependency tree is never source, and
 * local env files are secrets. `!.env.example` keeps the shareable sample tracked.
 */
export const PROJECT_GITIGNORE_RULES: readonly string[] = ["node_modules/", ".env", ".env.*", "!.env.example"]

export interface WorkspaceGenerationResult {
  readonly created: string[]
  readonly existing: string[]
  readonly notes: string[]
}

interface MaterializeTarget {
  readonly projectRoot: string
  readonly created: string[]
  readonly existing: string[]
  readonly notes: string[]
  /** Paths already reported, so a second template root never repeats a first root's entry. */
  readonly seen: Set<string>
}

function report(target: MaterializeTarget, rel: string, bucket: "created" | "existing"): void {
  if (target.seen.has(rel)) return
  target.seen.add(rel)
  target[bucket].push(rel)
}

/**
 * Materialize one template tree into the project. Existing paths always win; a directory
 * entry is created even when empty (the template itself is tracked, so a fresh clone gets
 * it back), and a symlink is skipped because a link cycle would recurse forever.
 */
function materialize(target: MaterializeTarget, dir: string, prefix: string): void {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    const entry = lstatSync(full)
    if (entry.isSymbolicLink()) {
      target.notes.push(`${rel}: skipped symlink; workspace templates copy regular files only`)
      continue
    }
    // A keeper marks its directory in the blueprint; the directory entry above is the
    // materialized shape, and the marker file itself stays out of the project.
    if (!entry.isDirectory() && name === TEMPLATE_KEEPER_FILE) continue
    const dest = join(target.projectRoot, rel)
    if (entry.isDirectory()) {
      if (pathPresence(dest) === "absent") {
        mkdirSync(dest, { recursive: true })
        report(target, `${rel}/`, "created")
      } else if (!lstatSync(dest).isDirectory()) {
        target.notes.push(`${rel}/: destination is not a directory; template subtree skipped`)
        continue
      } else {
        report(target, `${rel}/`, "existing")
      }
      materialize(target, full, rel)
      continue
    }
    if (presentOrUnknown(dest)) {
      report(target, rel, "existing")
      continue
    }
    mkdirSync(dirname(dest), { recursive: true })
    try {
      writeFileSync(dest, readFileSync(full), { flag: "wx" })
      report(target, rel, "created")
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "EEXIST") {
        report(target, rel, "existing")
        continue
      }
      throw error
    }
    if ((entry.mode & 0o111) !== 0) {
      try {
        chmodSync(dest, entry.mode & 0o777)
      } catch {
        // Best effort: an executable bit is a convenience, never a reason to fail startup.
      }
    }
  }
}

/**
 * Materialize the project template first, then an optional plugin template fills the gaps,
 * so a project file always wins over a preset with the same path. No template anywhere is
 * a normal, silent no-op.
 */
export function ensureWorkspaceTemplate(projectRoot: string, pluginRoot?: string): WorkspaceGenerationResult {
  const generation: WorkspaceGenerationResult = { created: [], existing: [], notes: [] }
  const target: MaterializeTarget = { projectRoot, ...generation, seen: new Set() }
  const roots = [{ base: projectRoot, rel: WORKSPACE_TEMPLATE_REL, root: join(projectRoot, WORKSPACE_TEMPLATE_REL) }]
  if (pluginRoot) roots.push({ base: pluginRoot, rel: PLUGIN_WORKSPACE_TEMPLATE_REL, root: join(pluginRoot, PLUGIN_WORKSPACE_TEMPLATE_REL) })
  for (const { base, rel, root } of roots) {
    if (!presentOrUnknown(root)) continue
    // A committed template link can point outside the workspace and copy its bytes into the project.
    const containmentError = workspaceContainmentError(base, [root])
    if (containmentError !== undefined) {
      generation.notes.push(`${rel}: ${containmentError}; template skipped`)
      continue
    }
    materialize(target, root, "")
  }
  return generation
}

/**
 * Append the project .gitignore rules (never rewriting existing lines) and name an unborn
 * HEAD. Both are facts an agent needs before its first commit, not user content.
 */
export function ensureWorkspaceHygiene(projectRoot: string): WorkspaceGenerationResult {
  const created: string[] = []
  const existing: string[] = []
  const notes: string[] = []
  const gitignore = appendGitignoreRules(projectRoot, PROJECT_GITIGNORE_RULES, notes)
  if (gitignore.added.length > 0) {
    const bucket = gitignore.created ? created : existing
    bucket.push(".gitignore")
    notes.push(`gitignore: added ${gitignore.added.join(", ")}`)
  } else {
    existing.push(".gitignore")
  }
  const repository = findRepository(projectRoot)
  if (repository && headShaState(repository.gitDir).kind === "none") {
    notes.push("git: HEAD is unborn (no commits yet); the dev branch and worktrees wait for the first commit")
  }
  return { created, existing, notes }
}

/** One startup pass for the project-specific half of the workspace; the workflow contract itself is seeded by `ensureStartupScaffold`. */
export function ensureWorkspaceGeneration(projectRoot: string, pluginRoot?: string): WorkspaceGenerationResult {
  const migration = migrateLegacyWorkspace(projectRoot, pluginRoot)
  const template = ensureWorkspaceTemplate(projectRoot, pluginRoot)
  const hygiene = ensureWorkspaceHygiene(projectRoot)
  return {
    created: [...template.created, ...hygiene.created],
    existing: [...template.existing, ...hygiene.existing, ...migration.existing],
    notes: [...migration.notes, ...template.notes, ...hygiene.notes],
  }
}

/**
 * Cold-start bootstrap for startup/workflow layout.
 *
 * On first bootstrap in a git repo (and safely on subsequent runs), provisions an idempotent
 * workflow scaffold: coordinator/workplace layout, goal runtime dirs, workflow
 * docs/templates, and gitignore rules for runtime artifacts. Outside a git repo the
 * docs blueprint and runtime dirs still seed immediately; only git/coordinator
 * pieces wait for a real repository. Everything is best effort and idempotent:
 * existing files are never overwritten, and failures are swallowed so plugin
 * setup/goal arming cannot crash.
 */
import { spawnSync } from "node:child_process"
import { statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { ensureGitRepoStartup, ensureRuntimeOnlyStartup, type WorkflowLayoutResult } from "./workflow.ts"

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown, which counts as present here. */
const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path)
    return true
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    return code !== "ENOENT" && code !== "ENOTDIR"
  }
}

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
 * Where the coordinator binary lives: the plugin checkout first, then the
 * project checkout. Returns an absolute path or `undefined` when neither
 * location has the binary.
 */
export function resolveCoordinatorBin(pluginRoot: string | undefined, projectRoot: string | undefined): string | undefined {
  const candidates: string[] = []
  if (pluginRoot) candidates.push(join(pluginRoot, "packages", "coordinator", "bin", "coordinator"))
  if (projectRoot) candidates.push(join(projectRoot, "packages", "coordinator", "bin", "coordinator"))
  for (const candidate of candidates) {
    if (presentOrUnknown(candidate)) return resolve(candidate)
  }
  return undefined
}

/** Whether `jq` is on PATH. Never throws. */
export function hasJq(): boolean {
  try {
    const result = spawnSync("sh", ["-c", "command -v jq"], { stdio: "ignore" })
    return result.status === 0
  } catch {
    return false
  }
}

interface StartupScaffoldOptions {
  readonly projectRoot: string
  /** Absolute plugin root, if known; the clean-code-habits skill seeds from here. */
  readonly pluginRoot?: string
  /** Learning log path from config (relative to project root or absolute). */
  readonly learningPath?: string
}

/**
 * Full startup scaffold for plugin bootstrap / goal arming. In git repos provisions the coordinator
 * workplace layout, goal runtime dirs, workflow docs/templates (SPEC.md,
 * docs/README.md, MAINTAINER.md), and appends missing gitignore rules for runtime
 * artifacts. Outside git repos provisions the same docs blueprint plus runtime-only
 * goal dirs with a clear note. Always idempotent, never overwrites, never throws.
 */
export function ensureStartupScaffold(options: StartupScaffoldOptions): WorkflowLayoutResult {
  const { projectRoot, pluginRoot, learningPath } = options
  try {
    // A presence-unknown `.git` (ELOOP/EACCES) still takes the git path: every write below
    // is tri-state/`wx`-guarded, while runtime-only would skip the whole workflow scaffold.
    if (!presentOrUnknown(join(projectRoot, ".git"))) {
      return ensureRuntimeOnlyStartup({ projectRoot, pluginRoot, learningPath })
    }
    return ensureGitRepoStartup({ projectRoot, pluginRoot, learningPath })
  } catch (error) {
    return { created: [], existing: [], notes: [`startup scaffold failed: ${String(error)}`] }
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
  specTemplate,
} from "./workflow.ts"

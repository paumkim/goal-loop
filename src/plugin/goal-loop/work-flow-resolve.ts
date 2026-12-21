/**
 * Per-project work-flow resolution: which `WorkFlow` plug a session project runs, decided
 * at trigger/wake time from the coordinator's runtime config — never from the loading
 * plugin instance — mirroring how the per-session belt is resolved. The composition root
 * (`src/plugin/setup.ts`) calls this per session and threads the result into the dispatcher
 * and watcher as `flowFor`; a config change mid-loop is therefore picked up at the next
 * wake, exactly like a belt change.
 *
 * Config lives in `<coordinatorRoot>/.goal-loop/coordinator/work-flow.json`, an ignored
 * runtime file shared by linked worktrees. The tracked coordinator `config.json` remains
 * read-only fallback for existing selections. Canonical shape:
 *
 * ```json
 * { "work": { "flow": "pentest", "pentestTarget": "nested/target" } }
 * { "work": { "flow": "rea", "reaTarget": "nested/target" } }
 * { "work": { "flow": "research-first" } }
 * ```
 *
 * Semantics:
 * - `work.flow` absent, `"maintain"`, or any unknown value → the maintain flow (the
 *   default; today's behavior, byte-identical).
 * - `work.flow: "pentest"` → a pentest plug whose target is `work.pentestTarget` when set.
 *   Targets must be relative and resolve inside the canonical session project root;
 *   absolute, escaping, and symlink-escaping targets are rejected, else the root is used.
 * - `work.flow: "rea"` → the opt-in read-only static-analysis plug, optionally bound to
 *   `work.reaTarget`; without a target it returns the existing targetless singleton.
 * - `work.flow: "research-first"` → read-only research followed by the normal implementation wake.
 * - Flat aliases `workFlow` / `pentestTarget` / `reaTarget` at the top level are accepted in
 *   the legacy coordinator config for existing projects.
 * - A missing config reads as maintain. Malformed config and invalid pentest/REA/research-first
 *   selections throw `WorkFlowResolutionError`: silently selecting maintain could run the wrong flow.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path"
import { coordinatorRoot, findRepository } from "../../core/coordinator/git.ts"
import { errorSignature } from "../../core/errors/index.ts"
import { isRecord } from "../../core/foundation/record.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import { researchFirstFlow } from "./flows/research-first/index.ts"
import { pentestFlow } from "./flows/pentest/index.ts"
import { reaFlow } from "./flows/rea/index.ts"
import { reaFlowForTarget } from "./flows/rea/target.ts"
import { assertWellFormedUnicode, WorkFlowResolutionError, isWorkFlowResolutionError } from "./work-flow-error.ts"
import type { WorkFlow } from "./work-flow.ts"

export { WorkFlowResolutionError, isWorkFlowResolutionError }

/** A non-empty string field of a config record, trimmed; anything else reads as absent. */
function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function canonicalizationError(label: string, path: string, error: unknown): WorkFlowResolutionError {
  return new WorkFlowResolutionError(`Could not canonicalize ${label} ${path}: ${errorSignature(error)}`, { cause: error })
}

/** Resolve existing ancestors without following a dangling symlink as though it were absent. */
function canonicalizePath(path: string, label: string, allowFile = false): string {
  const absolute = resolve(path)
  const missing: string[] = []
  let cursor = absolute
  for (;;) {
    try {
      lstatSync(cursor)
    } catch (error) {
      if (!isRecord(error) || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) throw canonicalizationError(label, absolute, error)
      const parent = dirname(cursor)
      if (parent === cursor) throw canonicalizationError(label, absolute, error)
      missing.unshift(basename(cursor))
      cursor = parent
      continue
    }
    let real: string
    try {
      real = realpathSync(cursor)
    } catch (error) {
      throw canonicalizationError(label, absolute, error)
    }
    try {
      const stats = statSync(real)
      if (!stats.isDirectory() && !(allowFile && missing.length === 0 && stats.isFile())) throw new Error("not a directory")
    } catch (error) {
      throw canonicalizationError(label, absolute, error)
    }
    return join(real, ...missing)
  }
}

function containedPath(root: string, candidate: string, label: string): string {
  const targetRelative = relative(root, candidate)
  if (targetRelative === ".." || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative)) {
    throw new WorkFlowResolutionError(`Invalid ${label} ${JSON.stringify(candidate)}: path resolves outside the session project root ${root}`)
  }
  return candidate
}

function containedCanonicalPath(root: string, candidate: string, label: string, allowFile = false): string {
  return containedPath(root, canonicalizePath(candidate, label, allowFile), label)
}

const WORK_FLOW_CONFIG_REL = join(".goal-loop", "coordinator", "work-flow.json")
const LEGACY_WORK_FLOW_CONFIG_REL = join(".goal-loop", "coordinator", "config.json")

function readFlowConfigText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return undefined
    throw new WorkFlowResolutionError(`Could not read work-flow config ${path}: ${errorSignature(error)}`, { cause: error })
  }
}

function parseFlowConfig(configText: string, path: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(configText)
  } catch (error) {
    throw new WorkFlowResolutionError(`Malformed work-flow config ${path}: ${errorSignature(error)}`, { cause: error })
  }
  if (!isRecord(parsed)) throw new WorkFlowResolutionError(`Malformed work-flow config ${path}: expected a JSON object`)
  return parsed
}

/**
 * Resolve the work flow for the project at `projectRoot` (the session's own project root,
 * derived by the caller from the session directory). Pentest targets default to that root;
 * REA targets are optional and retain the targetless singleton when absent.
 */
export function resolveWorkFlowForProject(projectRoot: string): WorkFlow {
  const root = canonicalizePath(projectRoot, "project root")
  const repository = findRepository(root)
  const configRoot = repository ? canonicalizePath(coordinatorRoot(repository), "coordinator root") : root
  const configPath = containedCanonicalPath(configRoot, join(configRoot, WORK_FLOW_CONFIG_REL), "work-flow config", true)
  let selectedPath = configPath
  let configText = readFlowConfigText(configPath)
  if (configText === undefined) {
    selectedPath = containedCanonicalPath(root, join(root, LEGACY_WORK_FLOW_CONFIG_REL), "legacy work-flow config", true)
    configText = readFlowConfigText(selectedPath)
  }
  if (configText === undefined) return maintainFlow
  const config = parseFlowConfig(configText, selectedPath)
  const work = isRecord(config.work) ? config.work : undefined
  if (config.work !== undefined && !work && typeof config.work === "string" && ["pentest", "rea", "research-first"].includes(config.work.trim().toLowerCase())) {
    throw new WorkFlowResolutionError(`Invalid ${config.work.trim().toLowerCase()} configuration: work must be an object containing flow`)
  }

  const flowName = (stringField(work, "flow") ?? stringField(config, "workFlow"))?.toLowerCase()
  if (flowName === "research-first") return researchFirstFlow
  if (flowName === "rea") {
    const targetValue = work?.reaTarget !== undefined ? work.reaTarget : config.reaTarget
    if (targetValue === undefined) return reaFlow
    if (typeof targetValue !== "string") throw new WorkFlowResolutionError("Invalid reaTarget: expected a relative path string")
    assertWellFormedUnicode(targetValue)
    const target = targetValue.trim()
    // Blank targets mean no explicit target and retain the targetless project-root flow.
    if (!target) return reaFlow
    if (/[\x00-\x1F\x7F-\x9F]/.test(targetValue)) throw new WorkFlowResolutionError("Invalid reaTarget: control characters are not allowed")
    const drivePrefix = /^[A-Za-z]:/.test(target)
    if (isAbsolute(target) || win32.isAbsolute(target) || drivePrefix) {
      const reason = drivePrefix && !isAbsolute(target) && !win32.isAbsolute(target) ? "absolute paths are rejected; drive-prefix paths are rejected" : "absolute paths are rejected"
      throw new WorkFlowResolutionError(`Invalid reaTarget ${JSON.stringify(target)}: ${reason}`)
    }
    // A win32 traversal is not a POSIX separator, but it must not become a literal safe-looking path.
    if (target.includes("\\") && target.split("\\").includes("..")) {
      throw new WorkFlowResolutionError(`Invalid reaTarget ${JSON.stringify(target)}: target resolves outside the session project root ${root}`)
    }
    if (target.split("/").includes("..")) {
      throw new WorkFlowResolutionError(`Invalid reaTarget ${JSON.stringify(target)}: target resolves outside the session project root ${root}`)
    }
    if (!/^[A-Za-z0-9._/@+-]+$/.test(target) || target.startsWith("~") || target.startsWith("-")) {
      throw new WorkFlowResolutionError(`Invalid reaTarget ${JSON.stringify(target)}: unsupported path characters`)
    }
    const targetRoot = resolve(root, target)
    containedPath(root, targetRoot, "reaTarget")
    return reaFlowForTarget(containedCanonicalPath(root, targetRoot, "reaTarget"))
  }
  if (flowName !== "pentest") return maintainFlow

  const targetValue = work?.pentestTarget !== undefined ? work.pentestTarget : config.pentestTarget
  if (targetValue !== undefined && typeof targetValue !== "string") {
    throw new WorkFlowResolutionError("Invalid pentestTarget: expected a relative path string")
  }
  if (typeof targetValue === "string") assertWellFormedUnicode(targetValue, "pentestTarget")
  const target = typeof targetValue === "string" ? targetValue.trim() : undefined
  if (target && typeof targetValue === "string" && /[\x00-\x1F\x7F-\x9F]/.test(targetValue)) {
    throw new WorkFlowResolutionError("Invalid pentestTarget: control characters are not allowed")
  }
  if (target && (isAbsolute(target) || win32.isAbsolute(target))) throw new WorkFlowResolutionError(`Invalid pentestTarget ${JSON.stringify(target)}: absolute paths are rejected`)

  const targetRoot = target ? resolve(root, target) : root
  const targetRelative = relative(root, targetRoot)
  if (targetRelative === ".." || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative)) {
    throw new WorkFlowResolutionError(`Invalid pentestTarget ${JSON.stringify(target ?? "")}: target resolves outside the session project root ${root}`)
  }
  return pentestFlow(containedCanonicalPath(root, targetRoot, "pentestTarget"))
}

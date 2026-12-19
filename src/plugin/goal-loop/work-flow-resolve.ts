/**
 * Per-project work-flow resolution: which `WorkFlow` plug a session project runs, decided
 * at trigger/wake time from that project's own coordinator config — never from the loading
 * plugin instance — mirroring how the per-session belt is resolved. The composition root
 * (`src/plugin/setup.ts`) calls this per session and threads the result into the dispatcher
 * and watcher as `flowFor`; a config change mid-loop is therefore picked up at the next
 * wake, exactly like a belt change.
 *
 * Config lives in `<projectRoot>/.goal-loop/coordinator/config.json` (the same file the
 * integration-branch reader inspects plugin-side). Canonical shape, nested like the
 * `cleancode` object in that file:
 *
 * ```json
 * { "work": { "flow": "pentest", "pentestTarget": "nested/target" } }
 * ```
 *
 * Semantics:
 * - `work.flow` absent, `"maintain"`, or any unknown value → the maintain flow (the
 *   default; today's behavior, byte-identical).
 * - `work.flow: "pentest"` → a pentest plug whose target is `work.pentestTarget` when set.
 *   Targets must be relative and resolve inside the canonical session project root;
 *   absolute, escaping, and symlink-escaping targets are rejected, else the root is used.
 * - `work.flow: "rea"` → the opt-in read-only static-analysis plug, with no target key.
 * - Flat aliases `workFlow` / `pentestTarget` at the top level are accepted as fallbacks
 *   for projects that already keep those keys flat beside `devBranch`.
 * - A missing config reads as maintain. Malformed config and invalid pentest/REA selections
 *   throw `WorkFlowResolutionError`: silently selecting maintain could run the wrong flow.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path"
import { errorSignature } from "../../core/errors/index.ts"
import { isRecord } from "../../core/foundation/record.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import { pentestFlow } from "./flows/pentest/index.ts"
import { reaFlow } from "./flows/rea/index.ts"
import type { WorkFlow } from "./work-flow.ts"

/** A config or target error that must not be hidden by a maintain-flow fallback. */
export class WorkFlowResolutionError extends Error {
  readonly code = "WORK_FLOW_RESOLUTION_ERROR"

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "WorkFlowResolutionError"
  }
}

/** Lets the manual dispatcher and watcher distinguish fail-closed config errors from transient reads, including across plugin module copies. */
export function isWorkFlowResolutionError(error: unknown): error is WorkFlowResolutionError {
  return isRecord(error) && error.code === "WORK_FLOW_RESOLUTION_ERROR"
}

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

/**
 * Resolve the work flow for the project at `projectRoot` (the session's own project root,
 * derived by the caller from the session directory). Pentest targets default to that root.
 */
export function resolveWorkFlowForProject(projectRoot: string): WorkFlow {
  const root = canonicalizePath(projectRoot, "project root")
  const configPath = containedCanonicalPath(root, join(root, ".goal-loop", "coordinator", "config.json"), "work-flow config", true)
  let configText: string
  try {
    configText = readFileSync(configPath, "utf8")
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return maintainFlow
    throw new WorkFlowResolutionError(`Could not read work-flow config ${configPath}: ${errorSignature(error)}`, { cause: error })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(configText)
  } catch (error) {
    throw new WorkFlowResolutionError(`Malformed work-flow config ${configPath}: ${errorSignature(error)}`, { cause: error })
  }
  if (!isRecord(parsed)) throw new WorkFlowResolutionError(`Malformed work-flow config ${configPath}: expected a JSON object`)
  const config = parsed
  const work = isRecord(config.work) ? config.work : undefined
  if (config.work !== undefined && !work && typeof config.work === "string" && ["pentest", "rea"].includes(config.work.trim().toLowerCase())) {
    throw new WorkFlowResolutionError(`Invalid ${config.work.trim().toLowerCase()} configuration: work must be an object containing flow`)
  }

  const flowName = (stringField(work, "flow") ?? stringField(config, "workFlow"))?.toLowerCase()
  if (flowName === "rea") return reaFlow
  if (flowName !== "pentest") return maintainFlow

  const targetValue = work?.pentestTarget !== undefined ? work.pentestTarget : config.pentestTarget
  if (targetValue !== undefined && typeof targetValue !== "string") {
    throw new WorkFlowResolutionError("Invalid pentestTarget: expected a relative path string")
  }
  const target = typeof targetValue === "string" ? targetValue.trim() : undefined
  if (target && (isAbsolute(target) || win32.isAbsolute(target))) throw new WorkFlowResolutionError(`Invalid pentestTarget ${JSON.stringify(target)}: absolute paths are rejected`)

  const targetRoot = target ? resolve(root, target) : root
  const targetRelative = relative(root, targetRoot)
  if (targetRelative === ".." || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative)) {
    throw new WorkFlowResolutionError(`Invalid pentestTarget ${JSON.stringify(target ?? "")}: target resolves outside the session project root ${root}`)
  }
  return pentestFlow(containedCanonicalPath(root, targetRoot, "pentestTarget"))
}

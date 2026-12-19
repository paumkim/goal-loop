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
 *   Targets must be relative and resolve inside the session project root; absolute and
 *   escaping targets are rejected, else the project root itself is used.
 * - Flat aliases `workFlow` / `pentestTarget` at the top level are accepted as fallbacks
 *   for projects that already keep those keys flat beside `devBranch`.
 * - A missing config reads as maintain. Malformed config and invalid pentest selections
 *   throw `WorkFlowResolutionError`: silently selecting maintain could run the wrong flow.
 */
import { readFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep, win32 } from "node:path"
import { errorSignature } from "../../core/errors/index.ts"
import { isRecord } from "../../core/foundation/record.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import { pentestFlow } from "./flows/pentest/index.ts"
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

/**
 * Resolve the work flow for the project at `projectRoot` (the session's own project root,
 * derived by the caller from the session directory). Pentest targets default to that root.
 */
export function resolveWorkFlowForProject(projectRoot: string): WorkFlow {
  const root = resolve(projectRoot)
  const configPath = join(root, ".goal-loop", "coordinator", "config.json")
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
  if (config.work !== undefined && !work && typeof config.work === "string" && config.work.trim().toLowerCase() === "pentest") {
    throw new WorkFlowResolutionError("Invalid pentest configuration: work must be an object containing flow")
  }

  const flowName = (stringField(work, "flow") ?? stringField(config, "workFlow"))?.toLowerCase()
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
  return pentestFlow(targetRoot)
}

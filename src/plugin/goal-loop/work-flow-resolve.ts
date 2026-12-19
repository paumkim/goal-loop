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
 * { "work": { "flow": "pentest", "pentestTarget": "../other-local-project" } }
 * ```
 *
 * Semantics:
 * - `work.flow` absent, `"maintain"`, or any unknown value → the maintain flow (the
 *   default; today's behavior, byte-identical).
 * - `work.flow: "pentest"` → a pentest plug whose target is `work.pentestTarget` when set
 *   (relative paths resolve against the project root, absolute paths as-is), else the
 *   project root itself — whatever repo the session is currently in, derived from the
 *   session/project directory passed in here. No project name or path is hardcoded.
 * - Flat aliases `workFlow` / `pentestTarget` at the top level are accepted as fallbacks
 *   for projects that already keep those keys flat beside `devBranch`.
 * - A missing, unreadable or malformed config reads as maintain: selection is never a
 *   reason to break the trigger.
 */
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { isRecord } from "../../core/foundation/record.ts"
import { maintainFlow } from "./flows/maintain/index.ts"
import { pentestFlow } from "./flows/pentest/index.ts"
import type { WorkFlow } from "./work-flow.ts"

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
  let config: Record<string, unknown> | undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(projectRoot, ".goal-loop", "coordinator", "config.json"), "utf8"))
    config = isRecord(parsed) ? parsed : undefined
  } catch {
    // Missing or malformed config is the ordinary no-selection case: maintain, silently.
    return maintainFlow
  }
  if (!config) return maintainFlow
  const work = isRecord(config.work) ? config.work : undefined
  const flowName = (stringField(work, "flow") ?? stringField(config, "workFlow"))?.toLowerCase()
  if (flowName !== "pentest") return maintainFlow
  const target = stringField(work, "pentestTarget") ?? stringField(config, "pentestTarget")
  return pentestFlow(target ? resolve(projectRoot, target) : resolve(projectRoot))
}

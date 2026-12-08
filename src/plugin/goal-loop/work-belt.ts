/**
 * The empty-belt rotation: one existing machine check per step, in wake order, resolved
 * against the project the session runs in. The belt is the work cycle's fallback when it
 * finds nothing safe to claim: instead of re-inspecting the same tree every idle minute,
 * each wake runs the next check. The checks adapt to the project — goal-loop's own scripts
 * when the project carries them, then its package scripts, then plain tree inspection — so
 * the recap never names a command the project cannot run.
 *
 * Cadence is deliberately absent here: steps replace idle time, never stretch it.
 */
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

/** One empty-belt check: a short id for the BELT line and the exact command to run. */
export interface BeltStep {
  readonly id: string
  readonly run: string
}

/** Package managers the belt can invoke a project script with, in lockfile-detection order. */
type PackageManager = "bun" | "pnpm" | "yarn" | "npm"

/**
 * Longest `id + run` one step may use. The reset recap must stay inside
 * `goal_reset_context`'s 900-char cap; everything around the BELT line is ~840 chars even
 * with two-digit counters, so a step gets the rest. Anything longer is dropped rather than
 * producing a wake whose recap the reset tool refuses.
 */
const BELT_STEP_MAX_CHARS = 60

/**
 * The six checks the goal-loop repository itself offers, in wake order. Kept as the belt for
 * callers with no project directory (direct tests, `WORK_RECAP`); a live session resolves
 * `beltStepsFor(directory)` instead.
 */
export const BELT_STEPS: readonly BeltStep[] = [
  { id: "harvest", run: "bun script/diag/backlog-harvest.ts --candidates" },
  { id: "doctor", run: "packages/coordinator/bin/coordinator doctor --json" },
  { id: "hygiene-core", run: "bun run hygiene src/core" },
  { id: "hygiene-runtime-plugin", run: "bun run hygiene src/runtime src/plugin" },
  { id: "diag", run: "bun run diag" },
  { id: "docs-watch", run: "bun script/gate/docs-watch.ts check" },
]

/** Filesystem facts one belt resolution needs; read-only and never throws. */
interface ProjectProbe {
  readonly packageManager: PackageManager
  readonly scripts: Readonly<Record<string, string>>
  exists(relativePath: string): boolean
  executable(relativePath: string): boolean
}

/**
 * True when a path exists. An unreadable-but-present path stays true so its check is
 * offered and fails loudly, matching the coordinator's presence probes.
 */
function present(root: string, relativePath: string): boolean {
  try {
    statSync(join(root, relativePath))
    return true
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    return code !== "ENOENT" && code !== "ENOTDIR"
  }
}

/** True only when the path is provably executable: an unreadable mode cannot run a command. */
function executable(root: string, relativePath: string): boolean {
  try {
    return (statSync(join(root, relativePath)).mode & 0o111) !== 0
  } catch {
    return false
  }
}

/** Read a project's package.json scripts; a missing or malformed file reads as no scripts. */
function readScripts(root: string): Readonly<Record<string, string>> {
  try {
    const parsed = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: unknown }
    if (typeof parsed.scripts !== "object" || parsed.scripts === null) return {}
    return Object.fromEntries(
      Object.entries(parsed.scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    )
  } catch {
    return {}
  }
}

/** The lockfile names the package manager; no lockfile reads as npm, the runtime every JS project has. */
function detectPackageManager(root: string): PackageManager {
  if (present(root, "bun.lock") || present(root, "bun.lockb")) return "bun"
  if (present(root, "pnpm-lock.yaml")) return "pnpm"
  if (present(root, "yarn.lock")) return "yarn"
  return "npm"
}

function probeProject(root: string): ProjectProbe {
  return {
    packageManager: detectPackageManager(root),
    scripts: readScripts(root),
    exists: (relativePath) => present(root, relativePath),
    executable: (relativePath) => executable(root, relativePath),
  }
}

/**
 * The belt for one project: every check that exists there, most specific first. `projectRoot`
 * is the directory the session runs in (the repo root in practice). Duplicate ids are kept
 * once, and a step longer than `BELT_STEP_MAX_CHARS` is dropped rather than overflowing the
 * reset recap; a project with nothing to check still rotates a read of its tree.
 */
export function beltStepsFor(projectRoot: string): readonly BeltStep[] {
  const probe = probeProject(projectRoot)
  const steps: BeltStep[] = []
  const add = (step: BeltStep | undefined): void => {
    if (step === undefined || step.id.length + step.run.length > BELT_STEP_MAX_CHARS || steps.some((existing) => existing.id === step.id)) return
    steps.push(step)
  }
  const script = (name: string): BeltStep | undefined => (probe.scripts[name] === undefined ? undefined : { id: name, run: `${probe.packageManager} run ${name}` })

  // goal-loop's own checks, when the project carries them (this repo and its worktrees).
  add(probe.exists("script/diag/backlog-harvest.ts") ? { id: "harvest", run: "bun script/diag/backlog-harvest.ts --candidates" } : undefined)
  add(probe.executable("packages/coordinator/bin/coordinator") ? { id: "doctor", run: "packages/coordinator/bin/coordinator doctor --json" } : undefined)
  add(probe.scripts.hygiene !== undefined && probe.exists("src/core") ? { id: "hygiene-core", run: `${probe.packageManager} run hygiene src/core` } : undefined)
  add(
    probe.scripts.hygiene !== undefined && probe.exists("src/runtime") && probe.exists("src/plugin")
      ? { id: "hygiene-runtime-plugin", run: `${probe.packageManager} run hygiene src/runtime src/plugin` }
      : undefined,
  )
  add(probe.scripts.diag !== undefined ? { id: "diag", run: `${probe.packageManager} run diag` } : undefined)
  add(probe.exists("script/gate/docs-watch.ts") ? { id: "docs-watch", run: "bun script/gate/docs-watch.ts check" } : undefined)

  // The project's own standard checks, whatever the stack: run them when the scripts exist.
  for (const name of ["test", "typecheck", "lint"] as const) add(script(name))

  // Nothing to check: still rotate a read of the tree instead of an empty belt.
  if (steps.length === 0) {
    add(probe.exists(".git") ? { id: "tree", run: "git status --short" } : { id: "tree", run: "ls -la" })
    add(probe.exists(".git") ? { id: "history", run: "git log --oneline -10" } : undefined)
  }
  return steps
}

/** The belt step a wake index names, wrapping around the rotation; garbage indexes read as the first step. */
export function beltStepFor(
  stepIndex: number,
  steps: readonly BeltStep[] = BELT_STEPS,
): { readonly id: string; readonly run: string; readonly index: number } {
  if (steps.length === 0) return { id: "tree", run: "git status --short", index: 0 }
  const finite = Number.isFinite(stepIndex) ? Math.trunc(stepIndex) : 0
  const index = ((finite % steps.length) + steps.length) % steps.length
  return { ...steps[index]!, index }
}

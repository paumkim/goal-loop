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
 * with two-digit counters. A longer step is dropped rather than breaking the wake.
 */
const STEP_MAX_CHARS = 60

/**
 * The seven checks the goal-loop repository itself offers, in wake order: the default for
 * callers with no project directory (direct tests, `workRecap()`). A live session resolves
 * `beltStepsFor(directory)` instead.
 */
export const BELT_STEPS: readonly BeltStep[] = [
  { id: "cleanup", run: "bun script/gate/selfcleanup.ts --apply" },
  { id: "harvest", run: "bun script/diag/backlog-harvest.ts --candidates" },
  { id: "doctor", run: "packages/coordinator/bin/coordinator doctor --json" },
  { id: "hygiene-core", run: "bun run hygiene src/core" },
  { id: "hygiene-runtime-plugin", run: "bun run hygiene src/runtime src/plugin" },
  { id: "diag", run: "bun run diag" },
  { id: "docs-watch", run: "bun script/gate/docs-watch.ts check" },
]

/**
 * stat that never throws. An unreadable path reads as absent: a belt candidate is offered
 * only when proved present, so a check nobody can read is never named in the recap.
 */
const statOf = (path: string) => {
  try {
    return statSync(path)
  } catch {
    return undefined
  }
}

const existsAt = (root: string, path: string): boolean => statOf(join(root, path)) !== undefined

const executableAt = (root: string, path: string): boolean => {
  const stat = statOf(join(root, path))
  return stat !== undefined && (stat.mode & 0o111) !== 0
}

/** The project's package.json scripts; a missing or malformed file reads as none. */
function scriptsOf(root: string): Record<string, string> {
  const scripts: Record<string, string> = {}
  try {
    const parsed = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }
    for (const [name, value] of Object.entries(parsed.scripts ?? {})) if (typeof value === "string") scripts[name] = value
  } catch {
    // No package.json (or unreadable): the belt falls through to its generic steps.
  }
  return scripts
}

const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
]

/** The lockfile names the package manager; no lockfile reads as npm, which every JS project has. */
function packageManagerOf(root: string): PackageManager {
  for (const [lockfile, manager] of LOCKFILES) if (existsAt(root, lockfile)) return manager
  return "npm"
}

/** Gate checks that read the whole tree; suite runners stay out because the `test` step covers them. */
const PROJECT_CHECKS = ["boundaries", "wiring", "secrets", "src-reads", "bloat", "codequality", "version", "dist", "tui", "shell", "prompt"] as const

/**
 * The belt for one project: every check that exists there, most specific first. `projectRoot`
 * is the directory the session runs in (the repo root in practice). A step longer than
 * `STEP_MAX_CHARS` is dropped; a project with nothing to check still rotates a read of its tree.
 */
export function beltStepsFor(projectRoot: string): readonly BeltStep[] {
  const scripts = scriptsOf(projectRoot)
  const pm = packageManagerOf(projectRoot)
  const candidates: Array<BeltStep & { readonly applies: boolean }> = [
    // First, because it is the only mutating step: backlog upsert, ledger compaction,
    // docs/compile refresh and hygiene on touched paths, so later read-only steps
    // inspect the cleaned tree. Offered only where the script itself is present.
    { id: "cleanup", run: "bun script/gate/selfcleanup.ts --apply", applies: existsAt(projectRoot, "script/gate/selfcleanup.ts") },
    { id: "harvest", run: "bun script/diag/backlog-harvest.ts --candidates", applies: existsAt(projectRoot, "script/diag/backlog-harvest.ts") },
    { id: "doctor", run: "packages/coordinator/bin/coordinator doctor --json", applies: executableAt(projectRoot, "packages/coordinator/bin/coordinator") },
    { id: "hygiene-core", run: `${pm} run hygiene src/core`, applies: scripts.hygiene !== undefined && existsAt(projectRoot, "src/core") },
    {
      id: "hygiene-runtime-plugin",
      run: `${pm} run hygiene src/runtime src/plugin`,
      applies: scripts.hygiene !== undefined && existsAt(projectRoot, "src/runtime") && existsAt(projectRoot, "src/plugin"),
    },
    { id: "diag", run: `${pm} run diag`, applies: scripts.diag !== undefined },
    { id: "docs-watch", run: "bun script/gate/docs-watch.ts check", applies: existsAt(projectRoot, "script/gate/docs-watch.ts") },
    // The project's remaining gate checks, one real scan each, before the generic scripts.
    ...PROJECT_CHECKS.map((name) => ({ id: name, run: `${pm} run check:${name}`, applies: scripts[`check:${name}`] !== undefined })),
    // The project's own standard checks, whatever the stack: run them when the scripts exist.
    { id: "test", run: `${pm} run test`, applies: scripts.test !== undefined },
    { id: "typecheck", run: `${pm} run typecheck`, applies: scripts.typecheck !== undefined },
    { id: "lint", run: `${pm} run lint`, applies: scripts.lint !== undefined },
  ]
  const steps = candidates
    .filter((candidate) => candidate.applies && candidate.id.length + candidate.run.length <= STEP_MAX_CHARS)
    .map(({ id, run }) => ({ id, run }))
  // Nothing to check: still rotate a read of the tree instead of an empty belt.
  if (steps.length === 0) {
    const git = existsAt(projectRoot, ".git")
    steps.push({ id: "tree", run: git ? "git status --short" : "ls -la" })
    if (git) steps.push({ id: "history", run: "git log --oneline -10" })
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

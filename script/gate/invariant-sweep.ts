#!/usr/bin/env bun
/**
 * invariant-sweep: standing gate for behavior-change hygiene.
 *
 * What it does
 *   Fails when shipped behavior changes (any `src/**` TypeScript source, the
 *   CLI bins, or the coordinator binary) lack matching `SPEC.md` and
 *   `docs/changelog.html` updates in the same change set. A per-slug note in
 *   `.goal-loop/changelog-pending/` counts as the changelog update: merge-next
 *   folds it into `docs/changelog.html` on the merged tree, so an agent can
 *   write the note once instead of hand-editing the generated changelog. A
 *   per-slug note in `.goal-loop/spec-pending/` counts as the SPEC.md update
 *   the same way: merge-next's `docs-auto` folds it into the slug's SPEC
 *   anchor on the merged tree, so no lease hand-edits the 1,700-line SPEC.md
 *   (or races another lease's anchor) just to satisfy this gate.
 *
 * How "change set" is detected
 *   Union of: working-tree/index changes (`git status --porcelain`, including
 *   untracked files) and commits on HEAD not reachable from the merge-base with
 *   the primary integration ref (`dev`, else `origin/dev`, else `main`,
 *   else `origin/main`). On a clean tree whose HEAD is at that base, the set is
 *   empty and the gate passes.
 *
 * What counts
 *   - behavior change: any changed `.ts`/`.tsx` path under `src/`, or any path
 *     under `bin/` or `packages/coordinator/bin/` (extension-gating `src/` keeps
 *     docs sitting beside code, e.g. `src/agents/README.md`, out of the set)
 *   - required companions: `SPEC.md` and `docs/changelog.html`
 *
 * CI push ranges: on a push to dev/main HEAD IS the integration ref, so the merge-base change set
 * is empty. Set GOAL_INVARIANT_BASE to the push's `before` sha to diff that range instead. An
 * unresolvable base is an error, never a silent pass. PR runs leave it unset and use the merge-base.
 *
 * Read-only. Never writes anything. Wired into `bun run check`.
 *
 * Pure helpers (`pathsOf`, `behaviorChanges`, `diagnose`, `formatFailures`,
 * `formatOk`) are exported for unit tests; I/O lives in `main()` which runs only
 * under `import.meta.main`.
 */
import { collectChangedPaths as collectChangedPathsCore, pathsOf } from "../../src/core/coordinator/changed-paths.ts"

/** Bin surfaces that constitute a behavior change requiring spec/changelog alignment. */
const BEHAVIOR_DIR_PREFIXES = ["bin/", "packages/coordinator/bin/"] as const
/** Every shipped TypeScript source under `src/`: core, runtime, plugin/hooks, TUI, and loose entry files. */
const SOURCE_PATH = /^src\/.*\.(?:ts|tsx)$/
const SPEC_PATH = "SPEC.md"
const CHANGELOG_PATH = "docs/changelog.html"
/** Per-slug changelog notes, folded into docs/changelog.html by merge-next. */
const PENDING_CHANGELOG_NOTE = /^\.goal-loop\/changelog-pending\/[a-z0-9-]+\.md$/
/** Per-slug SPEC notes, folded into SPEC.md anchors by merge-next's docs-auto. */
const PENDING_SPEC_NOTE = /^\.goal-loop\/spec-pending\/[a-z0-9-]+\.md$/

export { pathsOf }

export const isBehaviorPath = (path: string): boolean =>
  SOURCE_PATH.test(path) || BEHAVIOR_DIR_PREFIXES.some((prefix) => path.startsWith(prefix))

export function behaviorChanges(paths: readonly string[]): string[] {
  return paths.filter(isBehaviorPath).sort()
}

/** True for a changed per-slug changelog note that merge-next will fold in. */
export const isPendingChangelogNote = (path: string): boolean => PENDING_CHANGELOG_NOTE.test(path)

/** True for a changed per-slug SPEC note that merge-next will fold into SPEC.md. */
export const isPendingSpecNote = (path: string): boolean => PENDING_SPEC_NOTE.test(path)

/** The changelog companion is satisfied by the generated changelog or a pending note. */
export const hasChangelogCompanion = (changed: readonly string[]): boolean =>
  changed.some((path) => path === CHANGELOG_PATH || isPendingChangelogNote(path))

/** The SPEC companion is satisfied by SPEC.md or a pending per-slug note. */
export const hasSpecCompanion = (changed: readonly string[]): boolean =>
  changed.some((path) => path === SPEC_PATH || isPendingSpecNote(path))

/** Missing required companion docs for a non-empty behavior-change set. */
export function diagnose(changed: readonly string[]): string[] {
  const touched = behaviorChanges(changed)
  if (touched.length === 0) return []
  const failures: string[] = []
  if (!hasSpecCompanion(changed)) failures.push(`${SPEC_PATH} not updated for behavior changes`)
  if (!hasChangelogCompanion(changed)) failures.push(`${CHANGELOG_PATH} not updated for behavior changes`)
  if (failures.length > 0) {
    failures.push(`behavior changes: ${touched.join(", ")}`)
  }
  return failures
}

export function formatFailures(failures: readonly string[]): string {
  return ["invariant-sweep: behavior changes missing required doc updates:", ...failures.map((f) => `  - ${f}`)].join("\n")
}

export function formatOk(): string {
  return "invariant-sweep: ok (no behavior changes without a SPEC.md or spec-pending note and a changelog update)"
}

/** A present-but-blank base is an error, never unset: only an absent value may mean "no explicit base". */
export function resolveInvariantBase(envValue: string | undefined): string | undefined {
  if (envValue === undefined) return undefined;
  const trimmed = envValue.trim();
  if (!trimmed) {
    throw new Error("GOAL_INVARIANT_BASE is set but empty; unset it or set it to a base ref/sha");
  }
  return trimmed;
}

export function collectChangedPaths(cwd = process.cwd(), base?: string): string[] {
  const resolvedBase = resolveInvariantBase(base);
  // The core collector folds a failed git read (not a repository, missing binary) to
  // "no changes", which would silently disarm this gate outside a checkout — the
  // exact outcome main()'s "failed to evaluate" line exists for. Trace the
  // substantive reads via onError and fail on any of them; merge-base probing of
  // absent refs stays silent in the core, so a healthy repo is unaffected.
  let readFailed = false;
  const paths = collectChangedPathsCore(cwd, {
    // List untracked files individually: the default directory shorthand ("?? src/new-dir/")
    // hides a behavior change or a pending changelog note behind one directory entry.
    untrackedFiles: "all",
    ...(resolvedBase ? { base: resolvedBase } : {}),
    onError: () => { readFailed = true; },
  });
  if (readFailed) throw new Error("git change-set read failed; run inside a git checkout");
  return paths;
}

function main(): void {
  const argv = process.argv.slice(2)
  const usage = "usage: bun script/gate/invariant-sweep.ts"
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage)
    return
  }
  if (argv.length > 0) {
    console.error(usage)
    process.exit(2)
  }
  try {
    const failures = diagnose(collectChangedPaths(process.cwd(), resolveInvariantBase(process.env.GOAL_INVARIANT_BASE)))
    if (failures.length > 0) {
      console.error(formatFailures(failures))
      process.exit(1)
    }
    console.log(formatOk())
  } catch (error) {
    console.error(`invariant-sweep: failed to evaluate: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

if (import.meta.main) main()

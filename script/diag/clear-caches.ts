#!/usr/bin/env bun
/**
 * Remove build/plugin caches so the plugin runs from fresh source, then rebuild
 * and verify the plugin build output.
 *
 * Run: bun script/diag/clear-caches.ts          # dry run: print the plan, delete nothing
 *      bun script/diag/clear-caches.ts --apply  # actually remove the planned paths
 *
 * Covers the cache locations that can make a plugin load stale bytes:
 *  - Go build cache (`go env GOCACHE`) and module cache (`go env GOMODCACHE`)
 *  - OpenCode's cached plugin packages (~/.cache/opencode/npm)
 *  - `dist/` build output in this checkout and in coordinator worktrees
 *
 * Safety: deleting is opt-in (--apply). Every toolchain-reported global path must be
 * absolute and at least MIN_GLOBAL_PATH_DEPTH path segments deep, otherwise the run
 * aborts before touching anything. The worktree directory is read from the coordinator
 * config rather than hardcoded.
 *
 * `dist/` is rebuilt from `src/tui.tsx` after removal because the plugin's
 * `./tui` entry point imports it; leaving it deleted would break the plugin.
 * Tracked dist directories are preserved: deleting them would leave persistent
 * tracked deletions in the main checkout or a peer worktree.
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
export const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/** Detection probe: true when present or presence-unknown (`existsSync` follows symlinks, so a looped cache read as absent and verified clean). */
export const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path)
    return true
  } catch (error) {
    return !provesAbsence(error)
  }
}
import { basename, dirname, isAbsolute, join } from "node:path"

/** A global cache path must have at least this many non-empty segments (e.g. /home/user/.cache). */
export const MIN_GLOBAL_PATH_DEPTH = 3

export interface CacheSource {
  readonly label: string
  readonly path: string
}

export interface ClearCachesConfig {
  readonly repoRoot: string
  /** Worktree directory name, read from the coordinator config (not hardcoded). */
  readonly worktreeDir: string
  /** Toolchain-reported / home-relative global cache paths that require validation. */
  readonly globalPaths: readonly CacheSource[]
}

/** Minimal fs surface so the deletion logic can be tested with stubbed path sources. */
export interface CacheFs {
  readonly presentOrUnknown: (path: string) => boolean
  /** Names of immediate subdirectories of `parent`. */
  readonly worktreeDirs: (parent: string) => readonly string[]
  /** Tracked files below a dist directory; missing or undefined means the checkout could not be inspected. */
  readonly trackedFiles?: (path: string) => readonly string[] | undefined
  readonly rmSync: (path: string) => void
}

export interface ClearCachesOutcome {
  readonly apply: boolean
  /** Paths that exist and would be (or were) removed. */
  readonly plan: readonly CacheSource[]
  /** Paths that do not exist. */
  readonly absent: readonly CacheSource[]
  /** Dist directories preserved because they contain tracked files or could not be inspected. */
  readonly preserved: readonly CacheSource[]
  /** Checkouts whose dist output may need rebuilding after removal. */
  readonly rebuildRoots: readonly string[]
  /** Paths actually removed; empty in a dry run. */
  readonly removed: readonly CacheSource[]
}

/** True only for absolute paths that are deep enough to be a real cache location. */
export function isSafeGlobalPath(path: string): boolean {
  if (!path || !isAbsolute(path)) return false
  const segments = path.split(/[\\/]/).filter(Boolean)
  return segments.length >= MIN_GLOBAL_PATH_DEPTH
}

/**
 * Plan and optionally perform the deletions. Throws before any deletion when a
 * toolchain-reported global path is unsafe, so a bad toolchain answer can never
 * resolve to the working directory and delete unrelated files.
 */
export function clearCaches(config: ClearCachesConfig, fs: CacheFs, apply: boolean): ClearCachesOutcome {
  for (const { label, path } of config.globalPaths) {
    if (!isSafeGlobalPath(path)) {
      throw new Error(
        `refusing to clear ${label}: unsafe global path "${path}" ` +
          `(must be absolute and at least ${MIN_GLOBAL_PATH_DEPTH} path segments deep)`,
      )
    }
  }

  const plan: CacheSource[] = []
  const absent: CacheSource[] = []
  const preserved: CacheSource[] = []
  const rebuildRoots = new Set<string>()

  for (const item of config.globalPaths) {
    if (fs.presentOrUnknown(item.path)) plan.push(item)
    else absent.push(item)
  }

  const worktreeParent = join(config.repoRoot, config.worktreeDir)
  const distCandidates: CacheSource[] = fs.worktreeDirs(worktreeParent).map((name) => ({
    label: `stale worktree dist (${name})`,
    path: join(worktreeParent, name, "dist"),
  }))
  distCandidates.push({ label: "plugin build output", path: join(config.repoRoot, "dist") })

  for (const item of distCandidates) {
    const present = fs.presentOrUnknown(item.path)
    const tracked = fs.trackedFiles?.(item.path)
    // Include HEAD as well as the index: a staged deletion still has a tracked
    // artifact in HEAD and must never make the whole directory a deletion target.
    if (tracked !== undefined && tracked.length > 0) {
      preserved.push(item)
      continue
    }
    // Unknown tracking is preserved too: fail closed, even when the directory is absent.
    if (tracked === undefined) {
      preserved.push(item)
      continue
    }
    if (!present) continue
    plan.push(item)
    rebuildRoots.add(dirname(item.path))
  }

  const removed: CacheSource[] = []
  if (apply) {
    for (const item of plan) fs.rmSync(item.path)
    removed.push(...plan)
  }

  return { apply, plan, absent, preserved, rebuildRoots: [...rebuildRoots], removed }
}

const repoRoot = join(import.meta.dir, "..", "..")

const run = (argv: readonly string[], cwd?: string): string => {
  const result = Bun.spawnSync([...argv], { cwd, stdout: "pipe", stderr: "pipe" })
  const text = `${result.stdout.toString()}${result.stderr.toString()}`.trim()
  if (result.exitCode !== 0) {
    throw new Error(`${argv.join(" ")} failed (exit ${result.exitCode}): ${text}`)
  }
  return text
}

/** Match the coordinator's find_main_root so config is read from the same place it uses. */
function findMainRoot(): string {
  const result = Bun.spawnSync(["git", "worktree", "list", "--porcelain"], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (result.exitCode === 0) {
    const first = result.stdout
      .toString()
      .split("\n")
      .find((line) => line.startsWith("worktree "))
    if (first) return first.slice("worktree ".length).trim()
  }
  return repoRoot
}

export function readWorktreeDir(mainRoot: string, fallbackRoot: string = repoRoot): string {
  for (const root of [...new Set([mainRoot, fallbackRoot])]) {
    const configFile = join(root, ".goal-loop", "coordinator", "config.json")
    if (!presentOrUnknown(configFile)) continue
    try {
      const value: unknown = JSON.parse(readFileSync(configFile, "utf8"))
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        console.error(`warning: invalid worktreeDir in coordinator config ${configFile}; trying next config root`)
        continue
      }
      if ("worktreeDir" in value) {
        const dir = (value as { worktreeDir: unknown }).worktreeDir
        if (typeof dir === "string" && dir.trim()) return dir.trim()
        console.error(`warning: invalid worktreeDir in coordinator config ${configFile}; trying next config root`)
      }
    } catch (error) {
      // A coded fs failure (looped/unreadable config) aborts instead of silently
      // targeting the default worktree directory; only an unparseable config
      // falls through with a warning, so a dry run is never blocked by it.
      const code = (error as { code?: unknown } | null)?.code
      if (typeof code === "string" && !provesAbsence(error)) throw error
      if (code === "ENOENT" || code === "ENOTDIR") continue
      console.error(`warning: could not parse coordinator config ${configFile}; falling back to worktreeDir "worktree" — confirm before --apply`)
    }
  }
  return "worktree"
}

/** Immediate subdirectory names of parent; [] when parent is absent or a regular file, loud on presence-unknown (looped/unreadable). */
export function listWorktreeDirs(parent: string): string[] {
  if (!presentOrUnknown(parent)) return []
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch (error) {
    if (provesAbsence(error)) return []
    throw error
  }
}

/** Return tracked dist entries from both the index and HEAD; unknown state is not safe to delete. */
export function trackedFilesInCheckout(path: string): readonly string[] | undefined {
  try {
    const checkout = dirname(path)
    const dist = basename(path)
    const indexResult = Bun.spawnSync(["git", "-C", checkout, "ls-files", "-z", "--", dist], {
      stdout: "pipe",
      stderr: "pipe",
    })
    const headResult = Bun.spawnSync(["git", "-C", checkout, "ls-tree", "-r", "--name-only", "-z", "HEAD", "--", dist], {
      stdout: "pipe",
      stderr: "pipe",
    })
    if (indexResult.exitCode !== 0 || headResult.exitCode !== 0) return undefined
    const indexFiles = indexResult.stdout.toString().split("\0").filter(Boolean)
    const headFiles = headResult.stdout.toString().split("\0").filter(Boolean)
    return [...new Set([...indexFiles, ...headFiles])]
  } catch {
    return undefined
  }
}

const realFs: CacheFs = {
  presentOrUnknown,
  worktreeDirs: listWorktreeDirs,
  trackedFiles: trackedFilesInCheckout,
  rmSync: (path) => rmSync(path, { recursive: true, force: true }),
}

function main(): void {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log("usage: bun script/diag/clear-caches.ts [--apply]")
    return
  }
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--apply")) {
    console.error("usage: bun script/diag/clear-caches.ts [--apply]")
    process.exit(2)
  }
  const apply = argv[0] === "--apply"
  const home = process.env.HOME
  if (!home) throw new Error("HOME is not set")

  const config: ClearCachesConfig = {
    repoRoot,
    worktreeDir: readWorktreeDir(findMainRoot()),
    globalPaths: [
      { label: "Go build cache", path: run(["go", "env", "GOCACHE"]) },
      { label: "Go module cache", path: run(["go", "env", "GOMODCACHE"]) },
      { label: "OpenCode plugin package cache", path: join(home, ".cache", "opencode", "npm") },
    ],
  }

  const outcome = clearCaches(config, realFs, apply)
  for (const item of outcome.absent) console.log(`already absent ${item.label}: ${item.path}`)
  for (const item of outcome.preserved) {
    console.log(`preserved ${item.label} (tracked or unreadable): ${item.path}`)
  }
  for (const item of outcome.plan) {
    console.log(`${apply ? "removed" : "would remove"} ${item.label}: ${item.path}`)
  }

  if (!apply) {
    console.log("dry run: no paths were removed; re-run with --apply to delete them")
    return
  }

  const rebuildRoots = outcome.rebuildRoots.filter((root) =>
    outcome.removed.some((item) => item.path === join(root, "dist")),
  )
  const preservedRoots = new Set(outcome.preserved.map((item) => dirname(item.path)))
  const repoArtifacts = ["tui.js", "tui.d.ts"].map((file) => join(repoRoot, "dist", file))
  if (repoArtifacts.some((file) => !existsSync(file)) && !rebuildRoots.includes(repoRoot) && !preservedRoots.has(repoRoot)) {
    rebuildRoots.push(repoRoot)
  }
  for (const root of rebuildRoots) {
    console.log(run(["bun", "run", "compile"], root))
  }
  const checkRoots = new Set<string>([
    repoRoot,
    ...rebuildRoots,
    ...preservedRoots,
  ])
  for (const root of checkRoots) {
    console.log(run(["bun", "run", "check:dist"], root))
  }

  for (const { label, path } of config.globalPaths) {
    if (presentOrUnknown(path)) throw new Error(`stale ${label} remains: ${path}`)
  }
  // Readable-file checks on purpose: a looped artifact must fail as not rebuilt,
  // not pass as present. Preserved and rebuilt outputs are both verified.
  for (const root of checkRoots) {
    for (const file of ["tui.js", "tui.d.ts"]) {
      const artifact = join(root, "dist", file)
      if (!existsSync(artifact)) throw new Error(`${artifact} was not rebuilt from source`)
    }
  }
  console.log("verified: no stale build or plugin cache remains; dist outputs preserved or rebuilt")
}

if (import.meta.main) main()

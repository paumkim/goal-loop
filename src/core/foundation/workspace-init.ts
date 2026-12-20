/**
 * Workspace repository initialization.
 *
 * A brand-new project folder should be a ready git workspace before any agent starts:
 * the repository exists and the first commit gives HEAD something to point at, so the
 * coordinator can branch `dev` and create worktrees immediately. Only a folder with no
 * repository at all (and no enclosing one) is initialized; an explicit
 * `GOAL_LOOP_NO_GIT_INIT` opt-out keeps the older runtime-only startup. Everything is
 * best effort: a missing git binary or a failed commit leaves a note and never blocks
 * goal arming.
 */
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { findRepository } from "../coordinator/git.ts"
import { parseBool } from "../parse.ts"
import { presentOrUnknown } from "./presence.ts"

export const NO_GIT_INIT_ENV = "GOAL_LOOP_NO_GIT_INIT"

export interface WorkspaceRepositoryResult {
  readonly status: "existing" | "initialized" | "skipped" | "failed"
  readonly notes: readonly string[]
}

export interface InitialCommitResult {
  readonly sha?: string
  readonly notes: readonly string[]
}

interface GitRun {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: Error
}

function runGit(projectRoot: string, args: readonly string[]): GitRun {
  const result = spawnSync("git", args, { cwd: projectRoot, encoding: "utf8" })
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? undefined,
  }
}

/** First meaningful line of a failed git run, for a note a human can act on. */
function failure(run: GitRun): string {
  if (run.error) return run.error.message
  const message = run.stderr.trim()
  return message.length > 0 ? (message.split("\n")[0] ?? message) : `git exited ${String(run.status)}`
}

/**
 * Initialize a git repository in a folder that has none, unless it already sits inside
 * one (a nested repository would shadow the parent) or `GOAL_LOOP_NO_GIT_INIT` opts out.
 * Never touches an existing `.git` (file or directory) and never switches branches.
 */
export function ensureWorkspaceRepository(projectRoot: string, env: NodeJS.ProcessEnv = process.env): WorkspaceRepositoryResult {
  if (presentOrUnknown(join(projectRoot, ".git"))) return { status: "existing", notes: [] }
  if (findRepository(projectRoot)) return { status: "existing", notes: [] }
  if (parseBool(env[NO_GIT_INIT_ENV]) === true) {
    return { status: "skipped", notes: [`git: ${NO_GIT_INIT_ENV} is set; no repository was initialized`] }
  }
  const init = runGit(projectRoot, ["init", "--quiet"])
  if (init.error || init.status !== 0) {
    return { status: "failed", notes: [`git: could not initialize a repository (${failure(init)}); continuing without git`] }
  }
  return { status: "initialized", notes: ["git: initialized repository"] }
}

/**
 * Create the first commit when HEAD is unborn, so `dev` and worktrees have a base to
 * branch from. An existing commit is returned untouched. Staging excludes
 * `node_modules` (a dependency tree is never an initial commit) and the commit is never
 * signed: this is scaffolding, not a user-authored change. A missing git identity falls
 * back to a neutral goal-loop identity for this commit only, never for later commits.
 */
export function ensureInitialCommit(projectRoot: string): InitialCommitResult {
  const head = runGit(projectRoot, ["rev-parse", "--verify", "--quiet", "HEAD"])
  if (head.status === 0) return { sha: head.stdout.trim(), notes: [] }
  // Only a proved-unborn HEAD (git exit 1) gets a commit; an unreadable repository is left alone.
  if (head.error || head.status !== 1) return { notes: [] }
  const notes: string[] = []
  // Exclude local env files at every depth; the second pass keeps shareable .env.example files.
  const add = runGit(projectRoot, [
    "add",
    "-A",
    "--",
    ".",
    ":(exclude)node_modules",
    ":(exclude,glob)**/.env",
    ":(exclude,glob)**/.env.*",
  ])
  const examples = runGit(projectRoot, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    ":(glob)**/.env.example",
  ])
  const addExamples = examples.status === 0 && examples.stdout.trim() !== ""
    ? runGit(projectRoot, ["add", "-A", "--", ":(glob)**/.env.example"])
    : undefined
  const runs = [add, examples]
  if (addExamples !== undefined) runs.push(addExamples)
  const failedRun = runs.find((run) => run.error !== undefined || run.status !== 0)
  if (failedRun !== undefined) {
    notes.push(`git: could not stage every file (${failure(failedRun)}); committing the staged files`)
  }
  const identity: string[] = []
  for (const [key, fallback] of [
    ["user.name", "goal-loop"],
    ["user.email", "goal-loop@localhost"],
  ] as const) {
    if (runGit(projectRoot, ["config", key]).stdout.trim() === "") identity.push("-c", `${key}=${fallback}`)
  }
  const commit = runGit(projectRoot, [
    ...identity,
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "chore: initialize goal-loop workspace",
  ])
  if (commit.error || commit.status !== 0) {
    notes.push(`git: initial commit failed (${failure(commit)}); the dev branch and worktrees wait for a commit`)
    return { notes }
  }
  const sha = runGit(projectRoot, ["rev-parse", "HEAD"]).stdout.trim()
  notes.push(`git: initial commit ${sha.slice(0, 7)}`)
  return { sha, notes }
}

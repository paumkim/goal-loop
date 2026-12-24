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
import { join } from "node:path"
import { findRepository } from "../coordinator/git.ts"
import { parseBool } from "../parse.ts"
import { gitFailure, runGit, scaffoldIdentityArgs, stageScaffoldFiles } from "./bootstrap-commit.ts"
import { presentOrUnknown } from "./presence.ts"

export const NO_GIT_INIT_ENV = "GOAL_LOOP_NO_GIT_INIT"

/**
 * What the repository probe proved for a project folder. `local-repository` includes a
 * presence-unknown `.git` (still a marker); `enclosing-repository` has no local `.git` but sits
 * inside another checkout, which a nested `git init` must never shadow. Every variant carries
 * only its own notes, so "existing" can no longer mean three different things.
 */
export type WorkspaceRepositoryResult =
  | { readonly kind: "local-repository"; readonly notes: readonly string[] }
  | { readonly kind: "enclosing-repository"; readonly notes: readonly string[] }
  | { readonly kind: "initialized"; readonly notes: readonly string[] }
  | { readonly kind: "skipped"; readonly notes: readonly string[] }
  | { readonly kind: "failed"; readonly notes: readonly string[] }

export interface InitialCommitResult {
  readonly sha?: string
  readonly notes: readonly string[]
}

/**
 * Initialize a git repository in a folder that has none, unless it already sits inside
 * one (a nested repository would shadow the parent) or `GOAL_LOOP_NO_GIT_INIT` opts out.
 * Never touches an existing `.git` (file or directory) and never switches branches.
 */
export function ensureWorkspaceRepository(projectRoot: string, env: NodeJS.ProcessEnv = process.env): WorkspaceRepositoryResult {
  if (presentOrUnknown(join(projectRoot, ".git"))) return { kind: "local-repository", notes: [] }
  if (findRepository(projectRoot)) return { kind: "enclosing-repository", notes: [] }
  if (parseBool(env[NO_GIT_INIT_ENV]) === true) {
    return { kind: "skipped", notes: [`git: ${NO_GIT_INIT_ENV} is set; no repository was initialized`] }
  }
  const init = runGit(projectRoot, ["init", "--quiet"])
  if (init.error || init.status !== 0) {
    return { kind: "failed", notes: [`git: could not initialize a repository (${gitFailure(init)}); continuing without git`] }
  }
  return { kind: "initialized", notes: ["git: initialized repository"] }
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
  const failedRun = stageScaffoldFiles(projectRoot)
  if (failedRun !== undefined) {
    notes.push(`git: could not stage every file (${gitFailure(failedRun)}); committing the staged files`)
  }
  const commit = runGit(projectRoot, [
    ...scaffoldIdentityArgs(projectRoot),
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "chore: initialize goal-loop workspace",
  ])
  if (commit.error || commit.status !== 0) {
    notes.push(`git: initial commit failed (${gitFailure(commit)}); the dev branch and worktrees wait for a commit`)
    return { notes }
  }
  const sha = runGit(projectRoot, ["rev-parse", "HEAD"]).stdout.trim()
  notes.push(`git: initial commit ${sha.slice(0, 7)}`)
  return { sha, notes }
}

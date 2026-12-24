/**
 * Finishing commit for a first-run bootstrap.
 *
 * The startup scaffold commits early: the shipped skills, the coordinator binaries, the
 * workspace refresh and the project workspace template are written afterwards. A repository
 * this load just created therefore ended on git's default branch with untracked bootstrap
 * files, while the coordinator expects its main checkout on the integration branch and
 * tracked-clean (`coordinator doctor`), and a fast-forward merge would overwrite those
 * untracked files. This module owns the git plumbing the scaffold commits share and
 * finishes such a bootstrap: check out the integration branch, then commit whatever the
 * scaffold left pending. It runs only for a repository the current load created (the
 * caller owns that fact); an existing repository is never switched or committed, so a
 * user's checkout, branch and work in progress stay safe.
 */
import { spawnSync } from "node:child_process"
import { findRepository } from "../coordinator/git.ts"
import { coordinatorDevBranch } from "./integration-branch.ts"

export const BOOTSTRAP_COMMIT_MESSAGE = "chore: bootstrap goal-loop workspace"

export interface GitRun {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: Error
}

export interface BootstrapCommitResult {
  readonly notes: string[]
}

export function runGit(projectRoot: string, args: readonly string[]): GitRun {
  const result = spawnSync("git", args, { cwd: projectRoot, encoding: "utf8" })
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? undefined,
  }
}

/** First meaningful line of a failed git run, for a note a human can act on. */
export function gitFailure(run: GitRun): string {
  if (run.error) return run.error.message
  const message = run.stderr.trim()
  return message.length > 0 ? (message.split("\n")[0] ?? message) : `git exited ${String(run.status)}`
}

/**
 * Stage everything a scaffold owns: the whole tree except dependency directories and
 * local env files, then the shareable `.env.example` files at every depth. Returns the
 * first failed run, if any, so the caller can note it and still commit what staged.
 */
export function stageScaffoldFiles(projectRoot: string): GitRun | undefined {
  const add = runGit(projectRoot, [
    "add",
    "-A",
    "--",
    ".",
    ":(exclude)node_modules",
    ":(exclude,glob)**/.env",
    ":(exclude,glob)**/.env.*",
  ])
  const examples = runGit(projectRoot, ["ls-files", "--others", "--exclude-standard", "--", ":(glob)**/.env.example"])
  const addExamples = examples.status === 0 && examples.stdout.trim() !== ""
    ? runGit(projectRoot, ["add", "-A", "--", ":(glob)**/.env.example"])
    : undefined
  const runs = [add, examples]
  if (addExamples !== undefined) runs.push(addExamples)
  return runs.find((run) => run.error !== undefined || run.status !== 0)
}

/**
 * `-c user.name=… -c user.email=…` for a scaffold commit: only keys git has no configured
 * value for fall back to the neutral goal-loop identity, so a real identity is never
 * overridden and the fallback lasts for this one commit.
 */
export function scaffoldIdentityArgs(projectRoot: string): string[] {
  const identity: string[] = []
  for (const [key, fallback] of [
    ["user.name", "goal-loop"],
    ["user.email", "goal-loop@localhost"],
  ] as const) {
    if (runGit(projectRoot, ["config", key]).stdout.trim() === "") identity.push("-c", `${key}=${fallback}`)
  }
  return identity
}

/**
 * Finish the bootstrap of a repository this load just created: the checkout moves to the
 * configured integration branch (a successful no-op when already there) and the scaffold's
 * pending files are committed there, so the next startup and `coordinator doctor` see a
 * ready, clean workspace. Never throws; best effort with notes like the rest of the
 * startup scaffold.
 */
export function finishBootstrapCommit(projectRoot: string): BootstrapCommitResult {
  const notes: string[] = []
  const repository = findRepository(projectRoot)
  if (!repository) return { notes }
  const branch = coordinatorDevBranch(projectRoot, notes)
  if (branch === undefined) return { notes }
  const checkout = runGit(projectRoot, ["checkout", "--quiet", branch])
  if (checkout.error || checkout.status !== 0) {
    notes.push(`git: could not check out ${branch} (${gitFailure(checkout)}); bootstrap files stay uncommitted`)
    return { notes }
  }
  const staged = stageScaffoldFiles(projectRoot)
  if (staged !== undefined) notes.push(`git: could not stage every file (${gitFailure(staged)}); committing the staged files`)
  const pending = runGit(projectRoot, ["diff", "--cached", "--quiet"])
  if (pending.status === 0) return { notes }
  const commit = runGit(projectRoot, [
    ...scaffoldIdentityArgs(projectRoot),
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    BOOTSTRAP_COMMIT_MESSAGE,
  ])
  if (commit.error || commit.status !== 0) {
    notes.push(`git: bootstrap commit failed (${gitFailure(commit)})`)
    return { notes }
  }
  const sha = runGit(projectRoot, ["rev-parse", "HEAD"]).stdout.trim()
  notes.push(`git: bootstrap commit ${sha.slice(0, 7)} on ${branch}`)
  return { notes }
}

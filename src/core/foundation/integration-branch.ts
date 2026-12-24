/**
 * Integration-branch provisioning for the startup scaffold.
 *
 * The coordinator integrates work on `dev` (or the configured `devBranch`); a repository
 * without it has nowhere to merge a worktree branch back to. Creation happens at most once
 * per startup, at HEAD, and never switches branches, renames `main`, moves an existing ref
 * or overwrites anything. No commits yet means nothing to point at, so nothing is created.
 */
import { errorSignature } from "../errors/index.ts"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { branchExists, findRepository, headShaState } from "../coordinator/git.ts"
import { isRecord } from "./record.ts"
import { provesAbsence } from "./presence.ts"

/** `devBranch` from `.goal-loop/coordinator/config.json`: `dev` when absent or unnamed, `undefined`
 * when present but unreadable/malformed/invalid — the configured branch is unknown, and
 * creating the default ref beside it would prove nothing. Also names the branch the
 * bootstrap commit finishes on (`bootstrap-commit.ts`). */
export function coordinatorDevBranch(projectRoot: string, notes: string[]): string | undefined {
  try {
    const config: unknown = JSON.parse(readFileSync(join(projectRoot, ".goal-loop", "coordinator", "config.json"), "utf8"))
    // A non-object root, or a present-but-invalid devBranch, has no usable branch to read:
    // trace it like the malformed case below and create nothing, instead of the default `dev`.
    const record = isRecord(config) ? config : undefined
    if (!record || ("devBranch" in record && !(typeof record.devBranch === "string" && record.devBranch.trim()))) {
      const shapeError = new Error(record ? "devBranch has invalid shape: expected a non-empty string" : "coordinator config has invalid shape: expected a JSON object")
      notes.push(`.goal-loop/coordinator/config.json: has invalid shape (${String(shapeError)}), integration branch unknown; creating none`)
      return undefined
    }
    if (typeof record.devBranch === "string" && record.devBranch.trim()) {
      // The coordinator reads devBranch verbatim, so a trimmed ref would leave it merging into
      // a branch that does not exist. Refuse the padded value with a trace instead of renaming it.
      if (record.devBranch !== record.devBranch.trim()) {
        notes.push(`.goal-loop/coordinator/config.json: devBranch ${JSON.stringify(record.devBranch)} has surrounding whitespace; creating none`)
        return undefined
      }
      return record.devBranch
    }
  } catch (error) {
    // A missing config is the ordinary plain-repo case and stays silent. Any other failure
    // leaves a trace and creates no branch: the configured branch may have been something else.
    if (!provesAbsence(error)) {
      notes.push(`.goal-loop/coordinator/config.json: could not be read (${errorSignature(error)}), integration branch unknown; creating none`)
      return undefined
    }
  }
  return "dev"
}

/**
 * Whether `branch` is a legal git branch name before it is joined under `refs/heads`. Mirrors
 * `git check-ref-format`, so a configured `../../x` cannot escape the refs tree.
 */
function isValidBranchName(branch: string): boolean {
  // HEAD is a legal ref but not a legal *branch*: `git check-ref-format --branch HEAD` rejects it,
  // and checkout/worktree resolve it as the revision, not the ref we would create.
  if (branch.length === 0 || branch === "@" || branch === "HEAD" || branch.startsWith("-") || branch.endsWith("/")) return false
  if (/[~^:?*\[\]\\\s\x00-\x1f\x7f]/.test(branch) || branch.includes("..") || branch.includes("@{") || branch.includes("//")) return false
  return branch.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"))
}

/**
 * Create `branch` at current HEAD if it does not exist. Never switches branches, renames `main`, moves an
 * existing ref, or overwrites anything. No commits yet (proved-none HEAD) creates nothing silently; an
 * unreadable HEAD or commondir traces a note instead. Returns whether the branch was created.
 */
function ensureGitBranch(projectRoot: string, branch: string, notes?: string[]): boolean {
  const repository = findRepository(projectRoot)
  if (!repository) return false
  if (!isValidBranchName(branch)) {
    notes?.push(`git: ${JSON.stringify(branch)} is not a legal branch name; creating none`)
    return false
  }
  const gitDir = repository.gitDir
  if (branchExists(gitDir, branch)) return false
  const head = headShaState(gitDir)
  if (head.kind === "unknown") notes?.push(`git: HEAD could not be read, ${branch} branch unknown; creating none`)
  if (head.kind !== "sha") return false
  const sha = head.sha
  // Branches live in the shared (common) git dir, not a linked worktree's own git dir.
  let refsRoot = gitDir
  try {
    const common = readFileSync(join(gitDir, "commondir"), "utf8").trim()
    if (common) refsRoot = resolve(gitDir, common); else if (basename(dirname(gitDir)) === "worktrees") { notes?.push(`git: commondir empty, shared refs root unknown; ${branch} branch not created`); return false }
  } catch (error) {
    // Only a proved-absent commondir is the ordinary checkout; an unreadable one leaves the shared refs root unknown.
    if (!provesAbsence(error)) { notes?.push(`git: commondir could not be read, shared refs root unknown; ${branch} branch not created`); return false }
  }
  const refPath = join(refsRoot, "refs", "heads", ...branch.split("/"))
  mkdirSync(dirname(refPath), { recursive: true })
  writeFileSync(refPath, `${sha}\n`, { flag: "wx" }) // `wx`: never clobber an existing ref
  return true
}

/**
 * Ensure the configured integration branch exists at HEAD. Returns the branch name created
 * this run, or undefined when it already existed, could not be read, or had no commit to
 * point at. Notes carry the reason either way.
 */
export function ensureIntegrationBranch(projectRoot: string, notes: string[]): string | undefined {
  const branch = coordinatorDevBranch(projectRoot, notes)
  if (branch === undefined || !ensureGitBranch(projectRoot, branch, notes)) return undefined
  notes.push(`git: created ${branch} branch at HEAD`)
  return branch
}

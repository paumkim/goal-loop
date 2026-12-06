/**
 * Repository detection: walk up for `.git`, read HEAD for branch. No subprocess;
 * works for normal checkouts and linked worktrees (`.git` file with `gitdir:`).
 * Everything is read-only; an unreadable branch returns undefined ("branch when
 * known"), while a presence-unknown `.git` (ELOOP/EACCES) still anchors its own
 * directory rather than climbing into a parent repository.
 */
import { readFileSync, statSync } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"

const readIfFile = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Only ENOENT/ENOTDIR prove a path absent; ELOOP/EACCES leave its presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/**
 * Detection probe: true when present or presence-unknown; false only when absence is proved.
 * `statSync`/`existsSync` follow symlinks, so a looped `.git` conflates the two and would
 * read as absent although a marker demonstrably exists — anchoring then climbs into the
 * parent repository instead. Mirrors `presentOrUnknown` in src/core/coordinator/git.ts.
 */
const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path)
    return true
  } catch (error) {
    return !provesAbsence(error)
  }
}

/** Root directory of the git repository containing `startDir`, or undefined. */
export function findRepoRoot(startDir: string): string | undefined {
  let dir = resolve(startDir)
  for (;;) {
    const dotGit = join(dir, ".git")
    // Present-or-unknown anchors here: a looped `.git` cannot be statted or read, but
    // climbing past it would attribute this checkout (and the parent repo's branch) wrongly.
    if (presentOrUnknown(dotGit)) return dir
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

const gitDirFor = (repoRoot: string): string | undefined => {
  const dotGit = join(repoRoot, ".git")
  if (isDirectory(dotGit)) return dotGit
  const text = readIfFile(dotGit)
  const match = text?.match(/^gitdir:\s*(.+)\s*$/m)
  if (!match) {
    // Present-or-unknown but unreadable (looped `.git` file): the repo root was already
    // anchored by findRepoRoot; HEAD under it will read as unknown, never borrowed.
    return presentOrUnknown(dotGit) ? dotGit : undefined
  }
  const target = match[1]?.trim()
  if (!target) return undefined
  return isAbsolute(target) ? target : resolve(repoRoot, target)
}

/** Current branch name, or a short commit sha when detached, or undefined when unknown. */
export function currentBranch(repoRoot: string): string | undefined {
  const gitDir = gitDirFor(repoRoot)
  if (!gitDir) return undefined
  const head = readIfFile(join(gitDir, "HEAD"))
  if (head === undefined) return undefined
  const trimmed = head.trim()
  const refMatch = trimmed.match(/^ref:\s*refs\/heads\/(.+)$/)
  if (refMatch?.[1]) return refMatch[1]
  if (/^[0-9a-f]{7,40}$/i.test(trimmed)) return trimmed.slice(0, 12)
  return undefined
}

/** Repo root + branch for a path, computed defensively. */
export function repoInfoFor(path: string): { repo: string | undefined; branch: string | undefined } {
  const repo = findRepoRoot(isDirectory(path) ? path : dirname(path))
  return { repo, branch: repo ? currentBranch(repo) : undefined }
}

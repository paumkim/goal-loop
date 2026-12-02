/**
 * Repository detection: walk up for `.git`, read HEAD for branch. No subprocess;
 * works for normal checkouts and linked worktrees (`.git` file with `gitdir:`).
 * Everything is read-only; failure returns undefined ("branch when known").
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

/** Root directory of the git repository containing `startDir`, or undefined. */
export function findRepoRoot(startDir: string): string | undefined {
  let dir = resolve(startDir)
  for (;;) {
    const dotGit = join(dir, ".git")
    if (isDirectory(dotGit) || readIfFile(dotGit) !== undefined) return dir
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
  if (!match) return undefined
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

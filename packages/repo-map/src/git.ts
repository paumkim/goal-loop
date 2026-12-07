/** Thin git access: the working tree is the index, so there is nothing to keep in sync. */
import { execFileSync } from "node:child_process"

const MAX_BUFFER_BYTES = 64 * 1024 * 1024

export const runGit = (root: string, args: readonly string[]): string =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
  })

const nulPaths = (output: string): string[] => output.split("\0").filter((path) => path.length > 0)

/** Tracked files plus untracked-but-not-ignored files: the exact working tree, not HEAD. */
export const listRepoFiles = (root: string): string[] => {
  const output = runGit(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
  const seen = new Set<string>()
  for (const path of output.split("\0")) {
    if (path.length > 0) seen.add(path)
  }
  return [...seen].sort()
}

/**
 * Files with uncommitted edits, staged or not, plus untracked files. Empty on a clean tree.
 *
 * Every probe uses `-z`: without it git C-quotes paths containing tab, newline or
 * non-ASCII bytes, and a line trim would destroy leading/trailing-space names.
 * Only the HEAD probe may fail (a fresh repo has no HEAD); any other probe
 * failure propagates instead of folding to a clean tree.
 */
export const listChangedFiles = (root: string): string[] => {
  const changed = new Set<string>()
  const collect = (args: readonly string[]): void => {
    for (const path of nulPaths(runGit(root, args))) changed.add(path)
  }
  try {
    collect(["diff", "--name-only", "-z", "HEAD"])
  } catch {
    // No HEAD yet (fresh repo) is the only expected failure; the other probes still cover it.
  }
  collect(["diff", "--name-only", "-z"])
  collect(["diff", "--name-only", "--cached", "-z"])
  collect(["ls-files", "--others", "--exclude-standard", "-z"])
  return [...changed].sort()
}

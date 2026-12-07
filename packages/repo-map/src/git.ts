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

const nonEmptyLines = (output: string): string[] =>
  output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

/** Tracked files plus untracked-but-not-ignored files: the exact working tree, not HEAD. */
export const listRepoFiles = (root: string): string[] => {
  const output = runGit(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
  const seen = new Set<string>()
  for (const path of output.split("\0")) {
    if (path.length > 0) seen.add(path)
  }
  return [...seen].sort()
}

/** Files with uncommitted edits, staged or not, plus untracked files. Empty on a clean tree. */
export const listChangedFiles = (root: string): string[] => {
  const changed = new Set<string>()
  const probes: readonly (readonly string[])[] = [
    ["diff", "--name-only", "HEAD"],
    ["diff", "--name-only"],
    ["diff", "--name-only", "--cached"],
    ["ls-files", "--others", "--exclude-standard"],
  ]
  for (const args of probes) {
    try {
      for (const path of nonEmptyLines(runGit(root, args))) changed.add(path)
    } catch {
      // No HEAD yet (fresh repo) is the only expected failure; the other probes still cover it.
    }
  }
  return [...changed].sort()
}

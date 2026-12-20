/**
 * Read containment for repository-relative paths.
 *
 * A tracked path can be a symlink to anywhere on the host (`~/.ssh/id_rsa`, `/etc/shadow`). The
 * repo map, the packer and the import graph read tracked paths as if they were repository
 * content, so following such a link silently pulls outside bytes into model context. Reads are
 * therefore allowed only when the path still resolves inside the repository root.
 */
import { realpathSync } from "node:fs"
import { isAbsolute, relative, sep } from "node:path"

interface ContainedPath {
  readonly canonical: string
  readonly relative: string
}

const containedPath = (root: string, path: string): ContainedPath | undefined => {
  try {
    const canonicalRoot = realpathSync(root)
    const canonicalPath = realpathSync(path)
    const rel = relative(canonicalRoot, canonicalPath)
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
    return { canonical: canonicalPath, relative: rel }
  } catch {
    return undefined
  }
}

/**
 * Canonical path of `path` when, after resolving every symlink, it stays inside `root`;
 * undefined when it escapes or cannot be resolved (a dangling or looping link is not safe to read).
 */
export function containedRealPath(root: string, path: string): string | undefined {
  return containedPath(root, path)?.canonical
}

/** Repo-relative canonical path, so policy can follow an in-root symlink to its target. */
export function containedRepoPath(root: string, path: string): string | undefined {
  return containedPath(root, path)?.relative
}

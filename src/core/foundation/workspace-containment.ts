/**
 * Canonical containment for workspace writes. A missing destination is resolved from its
 * nearest existing ancestor, so a symlinked parent is still accounted for. An unresolved
 * path is not considered safe: callers leave it untouched.
 */
import { lstatSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { provesAbsence } from "./presence.ts"

function canonicalPath(path: string): string | undefined {
  const absolute = resolve(path)
  const missingSegments: string[] = []
  let current = absolute

  for (;;) {
    try {
      const resolved = realpathSync(current)
      return join(resolved, ...missingSegments)
    } catch (error) {
      if (!provesAbsence(error)) return undefined
    }

    try {
      // A dangling link has no realpath yet, but mkdir would follow it just the same.
      if (lstatSync(current).isSymbolicLink()) return undefined
    } catch (error) {
      if (!provesAbsence(error)) return undefined
      const parent = dirname(current)
      if (parent === current) return undefined
      missingSegments.unshift(basename(current))
      current = parent
      continue
    }
    return undefined
  }
}

/** Why `targets` cannot be written inside `root`, or undefined when all are contained. */
export function workspaceContainmentError(root: string, targets: readonly string[]): string | undefined {
  const canonicalRoot = canonicalPath(root)
  if (canonicalRoot === undefined) return "workspace root could not be resolved canonically"

  for (const target of targets) {
    const canonicalTarget = canonicalPath(target)
    if (canonicalTarget === undefined) return "workspace path could not be resolved canonically"
    const relativeTarget = relative(canonicalRoot, canonicalTarget)
    if (relativeTarget === ".." || relativeTarget.startsWith(`..${sep}`) || isAbsolute(relativeTarget)) {
      return "workspace path escapes the project root"
    }
  }
  return undefined
}

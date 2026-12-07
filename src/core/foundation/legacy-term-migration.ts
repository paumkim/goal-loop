/**
 * One-time migration of the legacy `.term/` runtime root to `.goal-loop/`, split out of
 * `workflow.ts` so the scaffold file stays under the source-size ratchet cap.
 */
import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync } from "node:fs"
import { dirname, join, relative } from "node:path"

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown, never safe-to-write. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

const pathPresence = (path: string): "present" | "absent" | "unknown" => {
  try {
    lstatSync(path)
    return "present"
  } catch (error) {
    return provesAbsence(error) ? "absent" : "unknown"
  }
}

/**
 * Move the legacy layout to `.goal-loop/`: `.term/goal-loop/*` lands directly in `.goal-loop/`,
 * while `coordinator/`, `loop/`, and `changelog-pending/` keep their names under it. Never
 * overwrites: an entry whose destination already exists stays in the legacy tree (two real
 * directories merge entry-by-entry), so a collision is left for a human instead of silently
 * discarding either side's bytes. Symlinks move as links and are never followed. The legacy
 * root is removed only once fully emptied. Returns the `.goal-loop/`-relative destinations
 * that moved.
 */
export function migrateLegacyTermDir(projectRoot: string): { moved: string[] } {
  const moved: string[] = []
  const legacyRoot = join(projectRoot, ".term")
  const destRoot = join(projectRoot, ".goal-loop")
  if (pathPresence(legacyRoot) === "absent") return { moved }
  try {
    if (lstatSync(legacyRoot).isSymbolicLink()) return { moved }
  } catch {
    return { moved }
  }
  const moveEntry = (src: string, dst: string): void => {
    let srcStat
    try {
      srcStat = lstatSync(src)
    } catch {
      return
    }
    if (pathPresence(dst) === "absent") {
      try {
        mkdirSync(dirname(dst), { recursive: true })
        renameSync(src, dst)
        moved.push(relative(projectRoot, dst))
      } catch {
        // A failed move leaves the entry in the legacy tree; nothing is lost or overwritten.
      }
      return
    }
    // Both sides exist: only merge two real directories; a file/symlink collision stays put.
    let dstStat
    try {
      dstStat = lstatSync(dst)
    } catch {
      return
    }
    if (!srcStat.isDirectory() || !dstStat.isDirectory()) return
    let entries: string[]
    try {
      entries = readdirSync(src)
    } catch {
      return
    }
    for (const entry of entries) moveEntry(join(src, entry), join(dst, entry))
  }
  const mappings: ReadonlyArray<readonly [string, string]> = [
    [join(legacyRoot, "goal-loop"), destRoot],
    [join(legacyRoot, "coordinator"), join(destRoot, "coordinator")],
    [join(legacyRoot, "loop"), join(destRoot, "loop")],
    [join(legacyRoot, "changelog-pending"), join(destRoot, "changelog-pending")],
    [join(legacyRoot, ".gitignore"), join(destRoot, ".gitignore")],
  ]
  for (const [src, dst] of mappings) moveEntry(src, dst)
  try {
    if (readdirSync(legacyRoot).length === 0) rmdirSync(legacyRoot)
  } catch {
    // Presence-unknown root: leave whatever is there untouched.
  }
  return { moved }
}

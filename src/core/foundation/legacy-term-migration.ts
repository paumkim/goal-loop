/**
 * One-time migration of the legacy `.term/` runtime root to `.goal-loop/`, split out of
 * `workflow.ts` so the scaffold file stays under the source-size ratchet cap. Besides moving
 * the entries it also repairs the loop config's recorded queue directory, which would
 * otherwise keep pointing at the legacy root the move just removed.
 */
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { pathPresence, provesAbsence } from "./presence.ts"
import { isRecord } from "./record.ts"

export interface LegacyTermMigration {
  /** `.goal-loop/`-relative destinations that moved. */
  readonly moved: string[]
  /** `.goal-loop/`-relative files whose recorded legacy path was rewritten to the new root. */
  readonly repaired: string[]
}

/**
 * Move the legacy layout to `.goal-loop/` and repair paths the move invalidated. Entry moves:
 * `.term/goal-loop/*` lands directly in `.goal-loop/`, while `coordinator/`, `loop/`, and
 * `changelog-pending/` keep their names under it. Never overwrites: an entry whose destination
 * already exists stays in the legacy tree (two real directories merge entry-by-entry), so a
 * collision is left for a human instead of silently discarding either side's bytes. Symlinks
 * move as links and are never followed. The legacy root is removed only once fully emptied.
 */
export function migrateLegacyTermDir(projectRoot: string): LegacyTermMigration {
  const moved = moveLegacyTermEntries(projectRoot)
  return { moved, repaired: repairMigratedLoopDir(projectRoot) }
}

/** Refuse destinations whose path crosses a symlink or cannot be inspected. */
function destinationPathUnsafe(projectRoot: string, destination: string): boolean {
  const rel = relative(projectRoot, destination)
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return true
  let current = projectRoot
  for (const segment of rel.split(sep)) {
    current = join(current, segment)
    try {
      if (lstatSync(current).isSymbolicLink()) return true
    } catch (error) {
      if (!provesAbsence(error)) return true
    }
  }
  return false
}

/** The entry moves of `migrateLegacyTermDir`: `.goal-loop/`-relative destinations that moved. */
function moveLegacyTermEntries(projectRoot: string): string[] {
  const moved: string[] = []
  const legacyRoot = join(projectRoot, ".term")
  const destRoot = join(projectRoot, ".goal-loop")
  if (pathPresence(legacyRoot) === "absent") return moved
  try {
    if (lstatSync(legacyRoot).isSymbolicLink()) return moved
  } catch {
    return moved
  }
  const moveEntry = (src: string, dst: string): void => {
    let srcStat
    try {
      srcStat = lstatSync(src)
    } catch {
      return
    }
    if (destinationPathUnsafe(projectRoot, dst)) return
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
    // Every entry merged: the emptied source directory is residue, not a collision. Leaving it
    // keeps the legacy root alive forever (it is re-walked on every startup), and an empty
    // `.term/loop` makes `repairMigratedLoopDir` treat the queue dir as still colliding, so the
    // config keeps naming a root the move removed. Best effort: a populated or unreadable
    // directory stays untouched.
    try {
      if (readdirSync(src).length === 0) rmdirSync(src)
    } catch {
      // Still populated or presence-unknown: leave it for the next run/human.
    }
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
  return moved
}

/**
 * The loop config records its own queue directory (`dir`, read by `Engine.queuePath` as
 * `${dir}/queue.jsonl`). Moving `.term/loop` to `.goal-loop/loop` without rewriting it leaves
 * the config pointing at the removed legacy path: the migrated queue is invisible and the
 * loop may recreate `.term/loop` beside the new root. Rewrite exactly that legacy path
 * (absolute or relative to the project root), also on trees migrated before this repair
 * existed. Only when `.term/loop` is proved absent: a collision left the legacy dir for a
 * human, so its queue must stay the one the config names. A missing or malformed config is
 * left to its own loud reader, and any other recorded dir is a deliberate choice, untouched.
 */
function repairMigratedLoopDir(projectRoot: string): string[] {
  if (pathPresence(join(projectRoot, ".term", "loop")) !== "absent") return []
  const configPath = join(projectRoot, ".goal-loop", "loop", "config.json")
  if (destinationPathUnsafe(projectRoot, configPath)) return []
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(configPath, "utf8"))
  } catch {
    return []
  }
  if (!isRecord(raw)) return []
  const record = raw as Record<string, unknown>
  if (typeof record.dir !== "string" || resolve(projectRoot, record.dir) !== resolve(projectRoot, ".term", "loop")) return []
  record.dir = resolve(projectRoot, ".goal-loop", "loop")
  try {
    writeFileSync(configPath, JSON.stringify(record, null, 2) + "\n")
  } catch {
    return []
  }
  return [".goal-loop/loop/config.json"]
}

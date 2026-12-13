/**
 * Last-resort convergence file: a byte copy of the newest goal snapshot, written by the server plugin on
 * every `changed` emission and read by the TUI when both RPC paths (`goal/get` and the `changed` stream)
 * are dead. The 2026-11-17 background-service storm (77 consecutive HTTP 500s on `/api/rpc/goal/get`,
 * zero `changed` deliveries) and the 2026-11-18 standalone repro (25+ consecutive 500s on a fresh TUI
 * instance whose evaluator verdict never reached the pill) both ended with the user staring at a pill
 * stuck on "goal checking" — with the terminal truth sitting, unread, in the plugin's store.
 *
 * The TUI plugin does not share the server plugin's storage domain, so the server writes a small JSON
 * mirror of each snapshot into a private tmp dir instead. Everything about the mirror is defensive:
 * atomic tmp+rename writes (a reader never sees half a file), owner-only permissions (the snapshot carries
 * the user's condition text), a no-op disable flag, and reads that drop malformed or foreign records.
 * The RPC and event paths remain primary; the mirror only ever backstops them.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseGoalSnapshot, sameDirectory } from "../coordinator/wire.ts"
import type { GoalSnapshot } from "../foundation/types.ts"
import { errorSignature } from "../errors/index.ts"
import { parseBool } from "../parse.ts"

interface GoalMirror {
  /** Best-effort atomic write; never throws. */
  readonly write: (snapshot: GoalSnapshot) => void
  /** Best-effort unlink (goal cleared); never throws. */
  readonly remove: (sessionID: string) => void
  /**
   * Parses the mirror for a session. `directory` scopes the read like the `changed` intake: a mismatch is
   * dropped (fail-open when absent). Returns undefined for a missing, unreadable or malformed mirror.
   */
  readonly read: (sessionID: string, directory?: string | undefined) => GoalSnapshot | undefined
  /**
   * Whether a mirror file exists for the session, apart from whether `read` can use it. The
   * distinction matters: an absent file is the server's clear signal (`remove` on a null
   * emission), while a present-but-malformed or foreign file is corruption to keep the cache
   * against, never a clear. Never throws; an unstatable path counts as present (keep the cache).
   */
  readonly has: (sessionID: string) => boolean
}

const fileFor = (dir: string, sessionID: string) => {
  // A sessionID may not traverse: strip anything path-like rather than encode it.
  const safe = sessionID.replace(/[^a-zA-Z0-9_-]/g, "_")
  return join(dir, `${safe}.json`)
}

/**
 * Shared `GOAL_LOOP_MIRROR` predicate for the server write and the TUI read: the canonical
 * false spellings (`0`/`false`/`no`/`off`, any case, trimmed) disable the mirror on both sides;
 * garbage, empty, and unset values keep it enabled (the legacy `!=="0"` posture, expanded).
 */
export const mirrorEnabledForEnv = (value: string | undefined): boolean => parseBool(value) !== false

export const createGoalMirror = (dir: string = join(tmpdir(), "goal-loop-mirror")): GoalMirror => {
  const ensured = new Set<string>()
  const write = (snapshot: GoalSnapshot): void => {
    const target = fileFor(dir, snapshot.sessionID)
    const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    const body = JSON.stringify(snapshot)
    const writeOnce = () => {
      if (!ensured.has(dir)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        ensured.add(dir)
      }
      writeFileSync(tmp, body, { mode: 0o600 })
      renameSync(tmp, target)
    }
    try {
      writeOnce()
    } catch (error) {
      // If the directory was removed after being ensured, recover once; the mirror must never affect the commit path.
      if (ensured.has(dir) && (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        try {
          ensured.delete(dir)
          writeOnce()
        } catch (error) {
          // Best effort still holds; the failure is visible instead of silent.
          console.warn("goal mirror write retry failed", { error: errorSignature(error) })
        }
        return
      }
      console.warn("goal mirror write failed", { error: errorSignature(error) })
    }
  }

  const remove = (sessionID: string): void => {
    try {
      rmSync(fileFor(dir, sessionID), { force: true })
    } catch (error) {
      // A failed unlink leaves a stale mirror the TUI could resurrect after a clear, so it is
      // warned (fenced) rather than silent; remove is infrequent, so no dedupe is needed.
      try {
        console.warn("goal mirror remove failed", { sessionID, error: errorSignature(error) })
      } catch {
        // The never-throws contract outranks the log line.
      }
    }
  }

  // The TUI re-reads the mirror on every convergence tick, so one unreadable/corrupt file would
  // otherwise warn forever. Warn once per distinct failure per session; a successful read (or an
  // ENOENT absence, the normal no-goal state) clears the memory so a later failure warns again.
  const readFailureBySession = new Map<string, string>()
  const warnReadFailureOnce = (sessionID: string, error: unknown): void => {
    const signature = errorSignature(error)
    if (readFailureBySession.get(sessionID) === signature) return
    readFailureBySession.set(sessionID, signature)
    try {
      console.warn("goal mirror read failed", { sessionID, error: signature })
    } catch {
      // The never-throws contract outranks the log line.
    }
  }

  const read = (sessionID: string, directory?: string | undefined): GoalSnapshot | undefined => {
    try {
      const raw = readFileSync(fileFor(dir, sessionID), "utf8")
      const parsed = parseGoalSnapshot(JSON.parse(raw))
      if (!parsed) {
        // Well-formed JSON with the wrong snapshot shape is corrupt like malformed JSON, not the
        // ordinary absent mirror (ENOENT above): warn once per distinct failure instead of folding
        // silently to "no goal" on every tick with no trace.
        warnReadFailureOnce(sessionID, new Error("goal mirror record has invalid shape"))
        return undefined
      }
      // A record whose sessionID disagrees with the requested one is corrupt, not usable optimism —
      // and not silence either: it warns once per distinct failure, like every other corrupt read.
      if (parsed.sessionID !== sessionID) {
        warnReadFailureOnce(sessionID, new Error("goal mirror record sessionID mismatch"))
        return undefined
      }
      // Same directory discipline as the `changed` intake: a foreign project's record never paints here.
      if (directory && !sameDirectory(parsed.directory, directory)) return undefined
      readFailureBySession.delete(sessionID)
      return parsed
    } catch (error) {
      // ENOENT/ENOTDIR prove the ordinary absent mirror (no goal yet, or cleared): never warn
      // for it, and forget any earlier failure so a future corrupt file is reported afresh.
      // Every other failure (unreadable, malformed JSON) must not pass as that absence.
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === "ENOENT" || code === "ENOTDIR") {
        readFailureBySession.delete(sessionID)
        return undefined
      }
      warnReadFailureOnce(sessionID, error)
      return undefined
    }
  }

  const has = (sessionID: string): boolean => {
    try {
      statSync(fileFor(dir, sessionID))
      return true
    } catch (error) {
      // Only ENOENT/ENOTDIR prove absence. Unknown presence (ELOOP/EACCES) must not be read
      // as a clear; the caller keeps its cached entry. `existsSync` cannot say this: it
      // never throws and reports every stat failure as plain absent.
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      return code !== "ENOENT" && code !== "ENOTDIR"
    }
  }

  return { write, remove, read, has }
}

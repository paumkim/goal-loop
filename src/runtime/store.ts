import { errorSignature } from "../core/errors/index.ts"
import { isLive, selectTerminalRecordsToPrune, type GoalRecord } from "../core/foundation/types.ts"
import { isRecord } from "../core/foundation/record.ts"
import { sameDirectory } from "../core/coordinator/wire.ts"
import { advanceScanCursor, type StoragePort } from "./ports.ts"
import { enqueueSerialized } from "../core/foundation/serial-queue.ts"

// Re-exported from core/wire.ts (the boundary-validation module) so existing importers and tests keep working.
export { sameDirectory }

const PREFIX = "goal/v1/"

export const keyFor = (sessionID: string) => `${PREFIX}${sessionID}`

function isGoalRecord(value: unknown): value is GoalRecord {
  if (!isRecord(value)) return false
  const r = value as Partial<GoalRecord>
  // `directory` is required by the type but absent on corrupt/legacy records; an unvalidated
  // `sameDirectory()` call would throw and kill the whole bulk restore.
  return (
    r.version === 1 &&
    typeof r.sessionID === "string" &&
    typeof r.condition === "string" &&
    typeof r.status === "string" &&
    typeof r.directory === "string"
  )
}

/**
 * Durable goal persistence on plugin storage, one key per session. Writes per session are chained so they
 * land in order without blocking callers; the in-memory record stays the source of truth.
 *
 * Probe mode (`readOnly`): saves and removes are dropped (and logged via `onError` is NOT called; the caller
 * gets `true` so callers behave as if the write landed). A probe instance (e.g. a headless opencode server
 * booted to exercise the plugin) therefore cannot mutate the live goal records, even by accident. Reads are
 * unaffected.
 */
export class GoalStore {
  private readonly chains = new Map<string, Promise<void>>()
  /** Signature of the last shape-invalid report per session: reads run on RPC/tick cadence, so one corrupt record must not spam onError. A valid or missing record clears it. */
  private readonly malformedBySession = new Map<string, string>()

  /** Report a present-but-malformed record once per session (missing stays silent): corrupt folds to "absent" like the mirror, but must leave a trace. */
  private reportMalformedOnce(sessionID: string): void {
    const error = new Error("goal record has invalid shape")
    const signature = errorSignature(error)
    if (this.malformedBySession.get(sessionID) === signature) return
    this.malformedBySession.set(sessionID, signature)
    this.observeError(error)
  }

  constructor(
    private readonly storage: StoragePort,
    private readonly onError: (error: unknown) => void,
    private readonly options: { readonly readOnly?: boolean } = {},
  ) {}

  save(record: GoalRecord): Promise<boolean> {
    if (this.options.readOnly) return Promise.resolve(true)
    const snapshot = structuredClone(record)
    return this.enqueue(record.sessionID, () => this.storage.set(keyFor(record.sessionID), snapshot))
  }

  remove(sessionID: string): Promise<boolean> {
    if (this.options.readOnly) return Promise.resolve(true)
    return this.enqueue(sessionID, () => this.storage.remove(keyFor(sessionID)))
  }

  /**
   * Reads one record; undefined when missing or malformed (proved absent/unusable). A failed
   * read REJECTS after surfacing through onError: folding it to undefined made a transient
   * failure read as "no such goal" at every decision gate (peek answered proved-absent).
   * Callers that may guess safely (telemetry spend, the hasRecord safe-side fold) catch it
   * themselves; a malformed value is reported once, a missing one never.
   */
  async load(sessionID: string): Promise<GoalRecord | undefined> {
    let stored: unknown
    try {
      stored = await this.storage.get(keyFor(sessionID))
    } catch (error) {
      // A rejected get is neither missing nor malformed: report it through the same hook writes
      // use, then let it reject so no caller can read the failure as a proved absence.
      this.observeError(error)
      throw error
    }
    if (stored === undefined) {
      this.malformedBySession.delete(sessionID)
      return undefined
    }
    if (!isGoalRecord(stored)) {
      this.reportMalformedOnce(sessionID)
      return undefined
    }
    this.malformedBySession.delete(sessionID)
    return stored
  }

  /** Fenced error-hook call shared by reads and queued writes: a throwing hook must never break either path. */
  private observeError(error: unknown): void {
    try {
      this.onError(error)
    } catch {
      // A throwing error hook is not allowed to break storage ordering or reads.
    }
  }

  /**
   * Restore-time hygiene across the whole store: apply the same age/count caps per directory to every directory
   * at plugin storage, not just the calling controller's own. Scans once, groups terminal records by their
   * `directory`, and applies `selectTerminalRecordsToPrune` to each group independently (a cap in one directory
   * never evicts another directory's records). Live records (active/paused) are never touched anywhere.
   * Oldest entries go first; reports exactly what it did (counts only — the dropped records are gone by design).
   * `directories` counts every directory that had at least one record (live or terminal) in the scan.
   * In probe mode (`readOnly`) nothing is removed and the report says so.
   *
   * `loggedTerminalIDs`, when given, resolves the confirmed terminal-outcome goal IDs for a directory. A terminal
   * record whose ID is in that set is removed regardless of age or count cap: the learning journal is now the
   * durable history, so keeping the record would only grow storage without adding information. Unlogged terminal
   * records stay on the caps (fail closed — never discard an outcome that was not confirmed written).
   */
  async pruneAllDirectories(
    nowMs: number,
    loggedTerminalIDs?: (directory: string) => ReadonlySet<string> | undefined,
  ): Promise<{ scanned: number; pruned: number; droppedAged: number; droppedBeyondCap: number; droppedLogged: number; unstampedKept: number; readOnly: boolean; directories: number }> {
    const byDirectory = new Map<string, GoalRecord[]>()
    let after: string | undefined
    const seenCursors = new Set<string>()
    do {
      const page = await this.storage.scan({ prefix: PREFIX, limit: 200, ...(after ? { after } : {}) })
      for (const entry of page.entries) {
        if (!isGoalRecord(entry.value)) {
          this.reportMalformedOnce(entry.key.slice(PREFIX.length))
          continue
        }
        this.malformedBySession.delete(entry.value.sessionID)
        const dir = entry.value.directory
        const list = byDirectory.get(dir)
        if (list) list.push(entry.value)
        else byDirectory.set(dir, [entry.value])
      }
      after = advanceScanCursor(after, page.next, seenCursors)
    } while (after)
    let scanned = 0
    let unstampedKept = 0
    let droppedAged = 0
    let droppedBeyondCap = 0
    let droppedLogged = 0
    const pruned: string[] = []
    for (const [directory, records] of byDirectory) {
      const logged = loggedTerminalIDs?.(directory)
      const loggedHere = logged ? records.filter((r) => !isLive(r.status) && logged.has(r.id)) : []
      // Live records are never candidates even when their goal ID happens to appear in the journal.
      const unlogged = logged && loggedHere.length > 0
        ? records.filter((r) => !logged.has(r.id))
        : records
      const selection = selectTerminalRecordsToPrune(unlogged, nowMs)
      scanned += selection.offered + loggedHere.length
      unstampedKept += selection.unstampedKept
      droppedAged += selection.droppedAged
      droppedBeyondCap += selection.droppedBeyondCap
      droppedLogged += loggedHere.length
      pruned.push(...selection.pruned, ...loggedHere.map((r) => r.sessionID))
    }
    if (this.options.readOnly)
      return { scanned, pruned: 0, droppedAged: 0, droppedBeyondCap: 0, droppedLogged: 0, unstampedKept, readOnly: true, directories: byDirectory.size }
    for (const sessionID of pruned) await this.remove(sessionID)
    return { scanned, pruned: pruned.length, droppedAged, droppedBeyondCap, droppedLogged, unstampedKept, readOnly: false, directories: byDirectory.size }
  }

  /**
   * Every live goal in the store, regardless of directory. Callers apply their own visibility rule.
   * A failed scan REJECTS like load()'s failed read (after surfacing through onError), and a
   * scan torn mid-pagination discards the pages already read: a partial or failed listing must
   * not read as the complete restore set, nor as a proved-empty one.
   */
  async loadLiveAll(): Promise<GoalRecord[]> {
    const found: GoalRecord[] = []
    let after: string | undefined
    const seenCursors = new Set<string>()
    try {
      do {
        const page = await this.storage.scan({ prefix: PREFIX, limit: 200, ...(after ? { after } : {}) })
        for (const entry of page.entries) {
          if (!isGoalRecord(entry.value)) {
            this.reportMalformedOnce(entry.key.slice(PREFIX.length))
            continue
          }
          this.malformedBySession.delete(entry.value.sessionID)
          if (isLive(entry.value.status)) found.push(entry.value)
        }
        after = advanceScanCursor(after, page.next, seenCursors)
      } while (after)
    } catch (error) {
      this.observeError(error)
      throw error
    }
    return found
  }

  /** Resolves once every queued write has settled. */
  async flush(): Promise<void> {
    // A write enqueued while we await is not in the snapshot, so drain until no chains remain.
    while (this.chains.size > 0) {
      await Promise.all([...this.chains.values()])
    }
  }

  /**
   * Every queued write resolves with whether it landed. The onError hook observes failures for logging; a throwing
   * hook must not wedge the chain or surface as an unhandled rejection, so both are fenced off here.
   */
  private enqueue(sessionID: string, write: () => Promise<void>): Promise<boolean> {
    return enqueueSerialized(this.chains, sessionID, async () => {
      try {
        await write()
        return true
      } catch (error) {
        this.observeError(error)
        return false
      }
    })
  }
}

/**
 * SQLite storage. Single local database; WAL; exactly one async writer.
 * Schema is append-only `events` + FTS5 index. Raw payload is stored separately
 * from the compact summary and only `get_event` returns it. Retrieval-only openers
 * use read-only mode. Unknown/corrupt stores are recreated safely.
 */
import { Database } from "bun:sqlite"
import { mkdirSync, rmSync, statSync } from "node:fs"
import { dirname } from "node:path"
import type { ContextEvent } from "./events.ts"
import { PAYLOAD_STORE_MAX_CHARS, truncateChars } from "./limits.ts"
import { redactSecrets } from "./redact.ts"

export interface StoredEvent {
  readonly id: number
  readonly ts: number
  readonly source: string
  readonly kind: string
  readonly repo: string | null
  readonly cwd: string | null
  readonly payload: string
  readonly summary: string
}

export const EVENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  repo TEXT,
  cwd TEXT,
  payload TEXT NOT NULL,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS events_source_ts ON events(source, ts);
CREATE INDEX IF NOT EXISTS events_repo_ts ON events(repo, ts);
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
  summary, repo, cwd, source, kind,
  tokenize = 'unicode61'
);
CREATE TRIGGER IF NOT EXISTS events_fts_ai AFTER INSERT ON events BEGIN
  INSERT INTO events_fts(rowid, summary, repo, cwd, source, kind)
  VALUES (new.id, new.summary, coalesce(new.repo, ''), coalesce(new.cwd, ''), new.source, new.kind);
END;
CREATE TRIGGER IF NOT EXISTS events_fts_ad AFTER DELETE ON events BEGIN
  INSERT INTO events_fts(events_fts, rowid, summary, repo, cwd, source, kind)
  VALUES ('delete', old.id, old.summary, coalesce(old.repo, ''), coalesce(old.cwd, ''), old.source, old.kind);
END;
`

export const ftsQueryFrom = (query: string): string => {
  const tokens = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((token) => token !== "")
    .slice(0, 32)
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(" ")
}

export interface EventFilters {
  readonly source?: string
  readonly repo?: string
  readonly sinceMs?: number
  readonly limit: number
}

const filterSql = (filters: EventFilters, params: (string | number)[], prefix = ""): string => {
  const clauses: string[] = []
  if (filters.sinceMs !== undefined) {
    clauses.push(`${prefix}ts >= ?`)
    params.push(Math.floor(filters.sinceMs))
  }
  if (filters.source !== undefined) {
    clauses.push(`${prefix}source = ?`)
    params.push(filters.source)
  }
  if (filters.repo !== undefined) {
    clauses.push(`${prefix}repo = ?`)
    params.push(filters.repo)
  }
  return clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : ""
}

/** Open (creating if needed) the database; applies pragmas. */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new Database(path)
  db.exec("PRAGMA journal_mode = WAL;")
  db.exec("PRAGMA synchronous = NORMAL;")
  db.exec("PRAGMA busy_timeout = 5000;")
  db.exec("PRAGMA foreign_keys = ON;")
  return db
}

/** Fenced error-hook call: a throwing hook must never break a retrieval read, mirroring `loadConfig`. */
function observeReadError(onError: ((error: unknown) => void) | undefined, error: unknown): void {
  try {
    onError?.(error)
  } catch {
    // A throwing error hook must not break the read path.
  }
}

/**
 * Open read-only for retrieval. Returns null when the store does not exist yet
 * (empty result sets, not an error). A store that exists but cannot be opened
 * also returns null, but surfaces through `onError` first: a corrupt or
 * unreadable store otherwise reads as "no events yet" with no trace.
 */
export function openDatabaseReadOnly(path: string, onError?: (error: unknown) => void): Database | null {
  if (path !== ":memory:") {
    try {
      statSync(path)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      // Only a proved-absent store is the silent "does not exist yet" case. Presence-unknown
      // (ELOOP/EACCES) falls through so the open below fails through `onError`; `existsSync`
      // conflated the two and skipped the trace entirely.
      if (code === "ENOENT" || code === "ENOTDIR") return null
    }
  }
  try {
    const db = new Database(path, { readonly: true })
    db.exec("PRAGMA busy_timeout = 5000;")
    return db
  } catch (error) {
    observeReadError(onError, error)
    return null
  }
}

/**
 * Retrieval-only open with an empty fallback; never creates or mutates the store.
 * A missing store folds to `empty` silently; a failed query (e.g. a corrupt file,
 * which SQLite opens lazily and only rejects on read) also folds to `empty` but
 * surfaces through `onError` first, mirroring `loadConfig`.
 */
export function withReadOnly<T>(path: string, fn: (db: Database) => T, empty: T, onError?: (error: unknown) => void): T {
  const db = openDatabaseReadOnly(path, onError)
  if (!db) return empty
  try {
    return fn(db)
  } catch (error) {
    observeReadError(onError, error)
    return empty
  } finally {
    db.close()
  }
}

/**
 * The single async writer. Capture tasks `enqueue`; writes are serialized onto one
 * promise chain so exactly one insert runs at a time. `drain()` flushes before shutdown.
 */
export class EventStore {
  private readonly db: Database
  private chain: Promise<unknown> = Promise.resolve()
  private pending = 0

  constructor(dbPath: string, private readonly extraPatterns: readonly RegExp[] = []) {
    this.db = openWriterDatabase(dbPath)
  }

  enqueue(event: ContextEvent): Promise<number> {
    this.pending += 1
    const task = this.chain.then(() => this.insert(event))
    // Keep the chain alive after a failed insert; surface the error to this caller only.
    this.chain = task.catch(() => undefined).finally(() => {
      this.pending -= 1
    })
    return task
  }

  private insert(event: ContextEvent): number {
    const payloadJson = truncateChars(redactSecrets(JSON.stringify(event.payload), this.extraPatterns), PAYLOAD_STORE_MAX_CHARS)
    const summary = redactSecrets(event.summary, this.extraPatterns)
    const repo = event.repo ? redactSecrets(event.repo, this.extraPatterns) : null
    const cwd = event.cwd ? redactSecrets(event.cwd, this.extraPatterns) : null
    const stmt = this.db.prepare(
      "INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    const insertInfo = stmt.run(Math.floor(event.ts), event.source, event.kind, repo, cwd, payloadJson, summary)
    return Number(insertInfo.lastInsertRowid)
  }

  /** Number of queued writes not yet finished. */
  get pendingWrites(): number {
    return this.pending
  }

  /** Wait until every queued write has settled. */
  async drain(): Promise<void> {
    await this.chain
  }

  async close(): Promise<void> {
    await this.drain()
    this.db.close()
  }
}

/**
 * Recent events, newest first by event `ts` (id breaks ties). Arrival `id`
 * must not be the sort key: shell/fs events can arrive out of ts order, and
 * ordering by id would present a delayed older event as the newest.
 */
export function recentEvents(db: Database, filters: EventFilters): StoredEvent[] {
  const params: (string | number)[] = []
  const where = filterSql(filters, params)
  const sql = `SELECT id, ts, source, kind, repo, cwd, payload, summary FROM events WHERE 1=1${where} ORDER BY ts DESC, id DESC LIMIT ?`
  params.push(Math.max(1, filters.limit))
  return db.query(sql).all(...params) as StoredEvent[]
}

/** FTS5 full-text search over summary/repo/cwd/source/kind; query tokens are quoted, never raw FTS syntax. Newest `ts` first, like `recentEvents`. */
export function searchEvents(db: Database, query: string, filters: EventFilters): StoredEvent[] {
  const fts = ftsQueryFrom(query)
  if (fts === "") return []
  const params: (string | number)[] = [fts]
  const filterParams: (string | number)[] = []
  const where = filterSql(filters, filterParams, "e.")
  const sql = `
    SELECT e.id, e.ts, e.source, e.kind, e.repo, e.cwd, e.payload, e.summary
    FROM events_fts f JOIN events e ON e.id = f.rowid
    WHERE events_fts MATCH ?${where}
    ORDER BY e.ts DESC, e.id DESC LIMIT ?`
  params.push(...filterParams, Math.max(1, filters.limit))
  return db.query(sql).all(...params) as StoredEvent[]
}

/** One event by id. */
export function getEvent(db: Database, id: number): StoredEvent | null {
  return (db.query("SELECT id, ts, source, kind, repo, cwd, payload, summary FROM events WHERE id = ?").get(id) as StoredEvent | null) ?? null
}

/** Recreate a corrupt/unreadable store safely (only called on explicit open failure). */
export function recreateDatabase(path: string): void {
  if (path === ":memory:") return
  rmSync(path, { force: true })
  rmSync(`${path}-wal`, { force: true })
  rmSync(`${path}-shm`, { force: true })
}

/** SQLite codes that prove the bytes are not a usable database (unlike permissions or a directory at the path). */
const CORRUPT_STORE_CODES: ReadonlySet<string> = new Set(["SQLITE_NOTADB", "SQLITE_CORRUPT"])

const isCorruptStoreError = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" && CORRUPT_STORE_CODES.has(code)
}

/**
 * Open the writer store, recreating it once when an explicit corruption error proves
 * the file unusable. Any other failure (permissions, a directory at the path) throws
 * unchanged: recreating there would delete bytes that were never shown to be corrupt.
 */
const openWriterDatabase = (path: string): Database => {
  let db: Database | undefined
  try {
    db = openDatabase(path)
    db.exec(EVENTS_SCHEMA)
    return db
  } catch (error) {
    try {
      db?.close()
    } catch {
      // A handle too broken to close is left to the process; the file is removed next.
    }
    if (!isCorruptStoreError(error)) throw error
    recreateDatabase(path)
    const retried = openDatabase(path)
    retried.exec(EVENTS_SCHEMA)
    return retried
  }
}

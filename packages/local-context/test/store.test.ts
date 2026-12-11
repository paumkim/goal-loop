import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import { EventStore, EVENTS_SCHEMA, recentEvents, searchEvents, getEvent, ftsQueryFrom, recreateDatabase } from "../src/store.ts"
import type { ContextEvent } from "../src/events.ts"

const event = (overrides: Partial<ContextEvent> = {}): ContextEvent => ({
  ts: 1_735_689_600_000,
  source: "shell",
  kind: "command",
  repo: "/repo",
  cwd: "/repo",
  payload: { cmd: "git status" },
  summary: "shell git status exit=0",
  ...overrides,
})

const memDb = (): Database => {
  const db = new Database(":memory:")
  db.exec(EVENTS_SCHEMA)
  return db
}

describe("EventStore", () => {
  test("writes events; payload separate from summary; append-only ids", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-store-"))
    try {
      const store = new EventStore(join(dir, "nested", "context.db"))
      const id1 = await store.enqueue(event())
      const id2 = await store.enqueue(event({ summary: "second" }))
      expect(id1).toBe(1)
      expect(id2).toBe(2)
      await store.close()
      // Reopen: data persisted; WAL recovered.
      const db = new Database(join(dir, "nested", "context.db"))
      const rows = db.query("SELECT * FROM events ORDER BY id").all() as unknown[]
      expect(rows).toHaveLength(2)
      expect((db.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal")
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("one async writer serializes concurrent enqueues in order", async () => {
    const store = new EventStore(":memory:")
    const ids = await Promise.all(Array.from({ length: 50 }, (_, i) => store.enqueue(event({ summary: `n${i}` }))))
    expect(ids).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
    const order = ids.slice().sort((a, b) => a - b)
    expect(ids).toEqual(order)
    await store.close()
  })

  test("payload stored capped; secrets scrubbed at ingest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-store-"))
    try {
      const path = join(dir, "context.db")
      const store = new EventStore(path)
      await store.enqueue(event({ payload: { cmd: "X", secret: "hunter2", big: "y".repeat(100_000) }, summary: "safe summary" }))
      await store.close()
      const db = new Database(path)
      const row = db.query("SELECT payload, summary FROM events").get() as { payload: string; summary: string }
      expect(row.summary).toBe("safe summary")
      expect(row.payload).not.toContain("hunter2")
      expect(row.payload.length).toBeLessThanOrEqual(32768)
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("raw payload separate from compact summary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-store-"))
    try {
      const path = join(dir, "context.db")
      const store = new EventStore(path)
      await store.enqueue(event({ payload: { cmd: "ls", extra: "z".repeat(1000) }, summary: "shell ls exit=0" }))
      await store.close()
      const db = new Database(path)
      const row = db.query("SELECT payload, summary FROM events").get() as { payload: string; summary: string }
      expect(row.summary).toBe("shell ls exit=0")
      expect(JSON.parse(row.payload)).toEqual({ cmd: "ls", extra: "z".repeat(1000) })
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a corrupt store is recreated on writer open", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-corrupt-store-"))
    try {
      const path = join(dir, "context.db")
      writeFileSync(path, "not a database")
      writeFileSync(`${path}-wal`, "stale wal")
      const store = new EventStore(path)
      expect(await store.enqueue(event())).toBe(1)
      await store.close()
      // Reopened cleanly: the corrupt bytes and stale sidecar are gone.
      const db = new Database(path)
      expect((db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(1)
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a non-corruption open failure is not recreated", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-store-dir-"))
    try {
      // A directory at the database path fails with SQLITE_CANTOPEN, not corruption:
      // deleting it would destroy bytes that were never shown to be unusable.
      expect(() => new EventStore(dir)).toThrow()
      expect(existsSync(dir)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("search + filters", () => {
  const seed = (db: Database): void => {
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (?, ?, ?, ?, ?, ?, ?)")
    insert.run(1000, "shell", "command", "/repoA", "/repoA", "{}", "shell cargo build exit=0")
    insert.run(2000, "fs", "change", "/repoA", "/repoA/src", "{}", "fs change src/main.rs")
    insert.run(3000, "shell", "command", "/repoB", "/repoB", "{}", "shell cargo build exit=1")
    insert.run(4000, "fs", "create", "/repoB", "/repoB", "{}", "fs create README.md")
  }

  test("FTS5 search matches summary; quoted tokens, no raw FTS syntax injection", () => {
    const db = memDb()
    seed(db)
    expect(searchEvents(db, "cargo", { limit: 10 })).toHaveLength(2)
    expect(searchEvents(db, "cargo build", { limit: 10 })).toHaveLength(2) // AND
    expect(searchEvents(db, "cargo OR", { limit: 10 })).toHaveLength(0) // 'OR' is a quoted token, not FTS syntax
    expect(searchEvents(db, '"; DROP TABLE events;--', { limit: 10 })).toHaveLength(0) // no FTS injection
    expect(searchEvents(db, '"', { limit: 10 })).toHaveLength(0)
    expect(searchEvents(db, "*", { limit: 10 })).toHaveLength(0)
    expect(searchEvents(db, "", { limit: 10 })).toHaveLength(0)
    expect(searchEvents(db, "nonexistentword", { limit: 10 })).toHaveLength(0)
    db.close()
  })

  test("ftsQueryFrom quotes tokens", () => {
    expect(ftsQueryFrom("hello world")).toBe('"hello" "world"')
    expect(ftsQueryFrom('a"b')).toBe('"a" "b"')
    expect(ftsQueryFrom("!!!")).toBe("")
  })

  test("recency order; source filter; repo filter; since filter; limit", () => {
    const db = memDb()
    seed(db)
    expect(recentEvents(db, { limit: 2 })[0]?.summary).toBe("fs create README.md")
    expect(recentEvents(db, { limit: 10 })[0]?.id).toBe(4)
    expect(recentEvents(db, { source: "shell", limit: 10 })).toHaveLength(2)
    expect(recentEvents(db, { source: "fs", limit: 10 })).toHaveLength(2)
    expect(recentEvents(db, { repo: "/repoA", limit: 10 })).toHaveLength(2)
    expect(recentEvents(db, { repo: "/repoB", limit: 10 })).toHaveLength(2)
    expect(recentEvents(db, { sinceMs: 2500, limit: 10 })).toHaveLength(2)
    expect(recentEvents(db, { sinceMs: 2500, source: "shell", limit: 10 })).toHaveLength(1)
    expect(recentEvents(db, { sinceMs: 2500, repo: "/repoB", source: "fs", limit: 10 })).toHaveLength(1)
    expect(recentEvents(db, { limit: 1 })).toHaveLength(1)
    db.close()
  })

  test("recent and search order by ts DESC (id breaks ties), not insertion id", () => {
    const db = memDb()
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (?, ?, ?, ?, ?, ?, ?)")
    // Arrival order (id) deliberately disagrees with ts: a delayed shell event
    // carrying an older timestamp must not outrank a newer event inserted before it.
    insert.run(3000, "shell", "command", "/repo", "/repo", "{}", "cargo newest-by-ts")
    insert.run(1000, "shell", "command", "/repo", "/repo", "{}", "cargo oldest-by-ts")
    insert.run(2000, "shell", "command", "/repo", "/repo", "{}", "cargo middle-by-ts")
    insert.run(2000, "shell", "command", "/repo", "/repo", "{}", "cargo middle-tie-later-id")
    expect(recentEvents(db, { limit: 10 }).map((row) => row.id)).toEqual([1, 4, 3, 2])
    expect(searchEvents(db, "cargo", { limit: 10 }).map((row) => row.id)).toEqual([1, 4, 3, 2])
    expect(recentEvents(db, { limit: 2 }).map((row) => row.id)).toEqual([1, 4])
    db.close()
  })

  test("search filters combine with FTS", () => {
    const db = memDb()
    seed(db)
    expect(searchEvents(db, "cargo", { source: "shell", limit: 10 })).toHaveLength(2)
    expect(searchEvents(db, "cargo", { repo: "/repoB", limit: 10 })).toHaveLength(1)
    expect(searchEvents(db, "cargo", { sinceMs: 2500, limit: 10 })).toHaveLength(1)
    expect(searchEvents(db, "cargo", { source: "fs", limit: 10 })).toHaveLength(0)
    db.close()
  })

  test("getEvent by id", () => {
    const db = memDb()
    seed(db)
    expect(getEvent(db, 3)?.summary).toBe("shell cargo build exit=1")
    expect(getEvent(db, 999)).toBeNull()
    db.close()
  })
})

describe("recreateDatabase", () => {
  test("removes the database file and its WAL/SHM sidecars", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-recreate-"))
    try {
      const path = join(dir, "events.db")
      for (const file of [path, `${path}-wal`, `${path}-shm`]) writeFileSync(file, "stale")
      recreateDatabase(path)
      // Leaving a sidecar behind would resurrect the corrupt bytes on the next open.
      for (const file of [path, `${path}-wal`, `${path}-shm`]) expect(existsSync(file)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an in-memory database is left alone", () => {
    expect(() => recreateDatabase(":memory:")).not.toThrow()
  })
})

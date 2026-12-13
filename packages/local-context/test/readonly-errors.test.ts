import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventStore, openDatabaseReadOnly, withReadOnly, recentEvents } from "../src/store.ts"
import { errorMessage, errorSignature } from "../src/errors.ts"

const tempDir = (): string => mkdtempSync(join(tmpdir(), "lc-readonly-errors-"))

describe("withReadOnly failures", () => {
  test("a missing store stays silent, like an absent store always has", () => {
    const dir = tempDir()
    try {
      const errors: unknown[] = []
      const value = withReadOnly(join(dir, "absent.db"), () => "ran", "empty", (error) => errors.push(error))
      expect(value).toBe("empty")
      expect(errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a corrupt store query failure folds to empty but reports through onError", () => {
    // SQLite opens a non-database file lazily, so the failure surfaces at query time:
    // folding it to the same empty value as a missing store made a corrupt store read
    // as "no events yet" with no trace.
    const dir = tempDir()
    try {
      const path = join(dir, "context.db")
      writeFileSync(path, "not a sqlite file at all")
      const errors: unknown[] = []
      const value = withReadOnly(
        path,
        (db) => recentEvents(db, { limit: 5 }),
        [],
        (error) => errors.push(error),
      )
      expect(value).toEqual([])
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain("not a database")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an unreadable store path folds to empty but reports through onError", () => {
    const dir = tempDir()
    try {
      // A directory where the database file should be: the read-only open itself fails.
      const errors: unknown[] = []
      const value = withReadOnly(dir, () => "ran", "empty", (error) => errors.push(error))
      expect(value).toBe("empty")
      expect(errors).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a presence-unknown store path folds to empty but reports through onError, unlike a missing one", () => {
    const dir = tempDir()
    try {
      // A self-referential symlink: stat fails with ELOOP on any uid. existsSync reads it as
      // absent, so the silent-missing path swallowed an existing-but-unopenable store with
      // no trace — retrieval read as "no events yet" exactly like the corrupt case above.
      const path = join(dir, "context.db")
      symlinkSync(path, path)
      const errors: unknown[] = []
      const value = withReadOnly(path, (db) => recentEvents(db, { limit: 5 }), [], (error) => errors.push(error))
      expect(value).toEqual([])
      expect(errors).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a throwing onError hook cannot break the read", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "context.db")
      writeFileSync(path, "not a sqlite file at all")
      const value = withReadOnly(
        path,
        (db) => recentEvents(db, { limit: 5 }),
        [],
        () => {
          throw new Error("reporter exploded")
        },
      )
      expect(value).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a healthy store answers without reporting", async () => {
    const dir = tempDir()
    try {
      const path = join(dir, "context.db")
      const store = new EventStore(path)
      await store.enqueue({ ts: 1_735_689_600_000, source: "shell", kind: "command", repo: "/repo", cwd: "/repo", payload: { cmd: "git status" }, summary: "shell git status exit=0" })
      await store.close()
      const errors: unknown[] = []
      const rows = withReadOnly(path, (db) => recentEvents(db, { limit: 5 }), [], (error) => errors.push(error))
      expect(rows).toHaveLength(1)
      expect(errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("openDatabaseReadOnly failures", () => {
  test("a directory in place of the store returns null but reports through onError", () => {
    const dir = tempDir()
    try {
      const errors: unknown[] = []
      expect(openDatabaseReadOnly(dir, (error) => errors.push(error))).toBeNull()
      expect(errors).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a missing store returns null silently", () => {
    const dir = tempDir()
    try {
      const errors: unknown[] = []
      expect(openDatabaseReadOnly(join(dir, "absent.db"), (error) => errors.push(error))).toBeNull()
      expect(errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("error rendering never throws", () => {
  test("errorSignature renders ordinary values exactly like String()", () => {
    expect(errorSignature(new Error("disk full"))).toBe(String(new Error("disk full")))
    expect(errorSignature("plain failure")).toBe("plain failure")
    expect(errorSignature(42)).toBe("42")
  })

  test("errorSignature renders a hostile value as [unprintable value] instead of throwing", () => {
    expect(() => errorSignature(Object.create(null))).not.toThrow()
    expect(errorSignature(Object.create(null))).toBe("[unprintable value]")
    const throwingToString = { toString: () => { throw new Error("nope") } }
    expect(errorSignature(throwingToString)).toBe("[unprintable value]")
  })

  test("errorMessage renders an Error by message and anything else by string form", () => {
    expect(errorMessage(new Error("disk full"))).toBe("disk full")
    expect(errorMessage("plain failure")).toBe("plain failure")
  })

  test("errorMessage renders hostile values as [unprintable value] instead of throwing", () => {
    expect(() => errorMessage(Object.create(null))).not.toThrow()
    expect(errorMessage(Object.create(null))).toBe("[unprintable value]")
    const hostile = new Error("hidden")
    Object.defineProperty(hostile, "message", {
      get: () => { throw new Error("nope") },
    })
    expect(errorMessage(hostile)).toBe("[unprintable value]")
  })
})

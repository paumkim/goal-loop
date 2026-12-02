import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventStore, openDatabaseReadOnly, recentEvents, searchEvents, getEvent } from "../src/store.ts"
import { getEventDetail, recentContext, searchContext } from "../src/retrieval.ts"
import { normalizeShellEvent, makeFsEvent } from "../src/events.ts"

const SECRETS = [
  "hunter2",
  "sk-abcdef0123456789abcdef",
  "ghp_abcdef0123456789abcdef0123",
  "AKIAIOSFODNN7EXAMPLE",
  "supersecretvalue",
  "mytoken12345",
  "password123",
]

const scanForSecrets = (text: string): string[] => SECRETS.filter((s) => text.includes(s))

describe("no-secret leakage end to end", () => {
  test("secrets in shell cmd, payload, summary never reach DB or any retrieval output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-secret-"))
    try {
      const path = join(dir, "context.db")
      const store = new EventStore(path)
      const event = normalizeShellEvent({
        cmd: `curl -u user:password123 https://x?token=mytoken12345 API_KEY=supersecretvalue TOKEN=sk-abcdef0123456789abcdef GITHUB_TOKEN=ghp_abcdef0123456789abcdef0123 AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE PASSWORD=hunter2`,
        cwd: "/tmp/work",
        exit_code: 0,
        session: "sess-1",
      })!
      await store.enqueue(event)
      // secrets inside structured payload values too
      const fsEvent = makeFsEvent({ kind: "change", path: "/tmp/work/.env.local", cwd: "/tmp/work", repo: undefined, branch: undefined, watchedRoot: "/tmp/work" })
      await store.enqueue({ ...fsEvent, payload: { ...fsEvent.payload, note: "PASSWORD=hunter2", key: "mytoken12345" } })
      await store.close()

      const db = openDatabaseReadOnly(path)!
      const serializedRows = JSON.stringify(db.query("SELECT * FROM events").all())
      expect(scanForSecrets(serializedRows)).toEqual([])

      const everything = JSON.stringify([
        recentEvents(db, { limit: 20 }),
        searchEvents(db, "curl", { limit: 20 }),
        searchEvents(db, "PASSWORD", { limit: 20 }),
        getEvent(db, 1),
        recentContext(db, { limit: 20 }),
        searchContext(db, { query: "token", limit: 20 }),
        getEventDetail(db, 1),
        getEventDetail(db, 2),
      ])
      expect(scanForSecrets(everything)).toEqual([])
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("sensitive file names are ignorable + never capture contents", () => {
    // makeFsEvent only records metadata; no file read anywhere in capture.
    const event = makeFsEvent({ kind: "change", path: "/repo/.env", cwd: "/repo", repo: "/repo", branch: "main", watchedRoot: "/repo" })
    expect(JSON.stringify(event)).not.toContain("hunter2")
    expect(Object.keys(event.payload)).not.toContain("content")
  })
})

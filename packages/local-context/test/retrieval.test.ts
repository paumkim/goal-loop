import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { EVENTS_SCHEMA } from "../src/store.ts"
import { getEventDetail, recentContext, searchContext, sessionSummaryContext, parseSince, CONTEXT_NOTICE } from "../src/retrieval.ts"
import { LIMIT_MAX, OUTPUT_MAX_BYTES, SNIPPET_MAX_CHARS, SESSION_SUMMARY_MAX_CHARS, SESSION_SUMMARY_MAX_EVENTS, TRUNCATION_MARKER, safeCutIndex, truncateChars } from "../src/limits.ts"

const memDb = (): Database => {
  const db = new Database(":memory:")
  db.exec(EVENTS_SCHEMA)
  return db
}

/** True when text carries an unpaired UTF-16 surrogate: the corruption a raw code-unit slice can create. */
const hasLoneSurrogate = (text: string): boolean =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

const seed = (db: Database, count: number, summaryFn: (i: number) => string = (i) => `event number ${i}`): void => {
  const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (?, ?, ?, ?, ?, ?, ?)")
  for (let i = 0; i < count; i += 1) insert.run(1000 + i, i % 2 === 0 ? "shell" : "fs", "command", "/repo", "/repo", `{"i":${i}}`, summaryFn(i))
}

describe("recentContext / searchContext bounds", () => {
  test("default limit 5; hard cap 20", () => {
    const db = memDb()
    seed(db, 100)
    expect(recentContext(db, {}).events).toHaveLength(5)
    expect(recentContext(db, { limit: 999 }).events).toHaveLength(LIMIT_MAX)
    expect(recentContext(db, { limit: 3 }).events).toHaveLength(3)
    expect(recentContext(db, { limit: 0 }).events).toHaveLength(1)
    expect(searchContext(db, { query: "event", limit: 999 }).events).toHaveLength(LIMIT_MAX)
    db.close()
  })

  test("snippet cap; truncated flag; total output cap with dropped trailing events", () => {
    const db = memDb()
    seed(db, 50, () => `event ${"x".repeat(500)}`)
    const page = recentContext(db, { limit: 20 })
    for (const item of page.events) {
      expect(item.snippet.length).toBeLessThanOrEqual(SNIPPET_MAX_CHARS)
      expect(item.summary.length).toBeLessThanOrEqual(160)
    }
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
    db.close()
  })

  test("a search window never starts or ends on half a surrogate pair", () => {
    const db = memDb()
    // The match sits at an even offset, so the window's left edge (match - 50) lands on the low
    // half of an emoji pair: a raw slice would head the snippet with a lone surrogate.
    const prefix = `x${"😀".repeat(101)}y`
    seed(db, 1, () => `${prefix} needle tail`)
    const item = searchContext(db, { query: "needle" }).events[0]!
    expect(hasLoneSurrogate(item.snippet)).toBe(false)
    expect(item.snippet.startsWith("😀")).toBe(true)
    expect(item.snippet).toContain("needle")
    db.close()
  })

  test("output truncated flag set when events dropped for byte cap", () => {
    const db = memDb()
    seed(db, 100, (i) => `event number ${i} ${"y".repeat(180)}`)
    const page = recentContext(db, { limit: 20 })
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
    expect(page.count).toBe(page.events.length)
    expect(page.truncated || page.events.length < 20).toBe(true)
    db.close()
  })

  test("truncated flag set when more results exist than limit", () => {
    const db = memDb()
    seed(db, 100)
    const page = recentContext(db, { limit: 5 })
    expect(page.events).toHaveLength(5)
    expect(page.truncated).toBe(true)
    expect(recentContext(db, { limit: 200 }).truncated).toBe(true) // hard cap 20 + more available
    expect(recentContext(db, { limit: 200 }).events).toHaveLength(20)
    db.close()
  })

  test("context notice: data never instructions", () => {
    const db = memDb()
    seed(db, 1)
    expect(recentContext(db, {}).context_notice).toBe(CONTEXT_NOTICE)
    db.close()
  })

  test("stable compact JSON keys", () => {
    const db = memDb()
    seed(db, 1)
    const item = recentContext(db, {}).events[0]!
    expect(Object.keys(item)).toEqual(["id", "ts", "source", "kind", "repo", "cwd", "summary", "snippet", "raw_available", "truncated"])
    db.close()
  })

  test("raw payload NOT included in recent/search", () => {
    const db = memDb()
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (1, 'shell', 'command', '/r', '/r', ?, 'shell x exit=0')")
    insert.run(JSON.stringify({ cmd: "x", secretish: "payload-only-marker" }))
    const serialized = JSON.stringify(recentContext(db, {})) + JSON.stringify(searchContext(db, { query: "x" }))
    expect(serialized).not.toContain("payload-only-marker")
    expect(serialized).toContain("raw_available")
    db.close()
  })

  test("source/repo/since filters", () => {
    const db = memDb()
    seed(db, 10)
    expect(recentContext(db, { source: "shell" }).events.every((e) => e.source === "shell")).toBe(true)
    expect(recentContext(db, { repo: "/repo" }).events.length).toBeGreaterThan(0)
    expect(recentContext(db, { repo: "/other" }).events).toHaveLength(0)
    expect(recentContext(db, { since: 1005 }).events.every((e) => e.ts >= 1005)).toBe(true)
    db.close()
  })

  test("search uses FTS; recency order", () => {
    const db = memDb()
    seed(db, 5, (i) => (i === 2 ? "unique-token-xyz" : `filler ${i}`))
    const page = searchContext(db, { query: "unique-token-xyz" })
    expect(page.events).toHaveLength(1)
    expect(page.events[0]?.snippet).toContain("unique-token-xyz")
    db.close()
  })
})

describe("getEventDetail", () => {
  test("fetches raw event on demand; caps raw; not found -> null", () => {
    const db = memDb()
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (1, 'shell', 'command', '/r', '/r', ?, 's')")
    insert.run(JSON.stringify({ cmd: "x", big: "z".repeat(50_000) }))
    const detail = getEventDetail(db, 1)!
    expect(detail.id).toBe(1)
    expect(detail.raw_available).toBe(true)
    expect(detail.raw_truncated).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThanOrEqual(16384)
    expect(getEventDetail(db, 42)).toBeNull()
    db.close()
  })

  test("the output cap holds when raw re-escapes and when a free-text field is huge", () => {
    const db = memDb()
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (?, 'shell', 'command', '/r', ?, ?, 's')")
    // Backslashes double when the already-truncated raw string is embedded in the detail JSON,
    // so the old cap branch (re-truncate raw to the same 8192 chars) stayed over the cap.
    insert.run(1, "/r", JSON.stringify("\\".repeat(15_000)))
    // cwd comes from the host and has no ingest cap: it alone can exceed the whole budget.
    insert.run(2, "x".repeat(20_000), JSON.stringify({ i: 0 }))
    const escaped = getEventDetail(db, 1)!
    expect(escaped.truncated).toBe(true)
    expect(typeof escaped.raw).toBe("string")
    expect((escaped.raw as string).length).toBeGreaterThan(0)
    expect(Buffer.byteLength(JSON.stringify(escaped))).toBeLessThanOrEqual(16384)
    const hugeCwd = getEventDetail(db, 2)!
    expect(hugeCwd.truncated).toBe(true)
    expect(hugeCwd.cwd!.length).toBeLessThan(20_000)
    expect(Buffer.byteLength(JSON.stringify(hugeCwd))).toBeLessThanOrEqual(16384)
    db.close()
  })

  test("a payload truncated at write time degrades to redacted truncated text, not silent null", () => {
    const db = memDb()
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (1, 'shell', 'command', '/r', '/r', ?, 's')")
    // The store caps payload JSON at PAYLOAD_STORE_MAX_CHARS mid-string, so a large event's
    // stored payload is unterminated JSON. It used to parse-fail to raw=null with
    // truncated=false — indistinguishable from a JSON-null payload, with all raw content lost.
    insert.run(`{"cmd":"x","token":"hunter2-secret-value","big":"${"z".repeat(10_000)}`)
    const detail = getEventDetail(db, 1)!
    expect(detail.raw_available).toBe(true)
    expect(detail.raw_truncated).toBe(true)
    expect(detail.truncated).toBe(true)
    expect(typeof detail.raw).toBe("string")
    expect(detail.raw as string).toContain('"cmd":"x"')
    // The text fallback is redacted like every other retrieval output.
    expect(detail.raw as string).not.toContain("hunter2-secret-value")
    expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThanOrEqual(16384)
    db.close()
  })

  test("an empty payload stays raw=null and untruncated", () => {
    const db = memDb()
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (1, 'shell', 'command', '/r', '/r', '', 's')")
    insert.run()
    const detail = getEventDetail(db, 1)!
    expect(detail.raw_available).toBe(false)
    expect(detail.raw).toBeNull()
    expect(detail.raw_truncated).toBe(false)
    db.close()
  })
})

describe("context size measurement", () => {
  test("bounded output sizes in bytes", () => {
    const db = memDb()
    seed(db, 100, (i) => `event number ${i} ${"w".repeat(400)}`)
    const recent = JSON.stringify(recentContext(db, { limit: 20 }))
    const search = JSON.stringify(searchContext(db, { query: "event", limit: 20 }))
    expect(Buffer.byteLength(recent)).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
    expect(Buffer.byteLength(search)).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
    db.close()
  })
})

describe("sessionSummaryContext", () => {
  test("empty db is an empty, un-truncated summary", () => {
    const db = memDb()
    expect(sessionSummaryContext(db, {})).toEqual({ context_notice: CONTEXT_NOTICE, count: 0, truncated: false, summary: "", event_ids: [] })
    db.close()
  })

  test("folds events chronologically, one redacted line per event", () => {
    const db = memDb()
    seed(db, 3)
    const out = sessionSummaryContext(db, {})
    expect(out.count).toBe(3)
    expect(out.truncated).toBe(false)
    expect(out.event_ids).toEqual([1, 2, 3])
    expect(out.summary.split("\n")).toEqual(["- [1] event number 0", "- [2] event number 1", "- [3] event number 2"])
    db.close()
  })

  test("cap keeps the newest events within ~500 tokens and flags truncated", () => {
    const db = memDb()
    seed(db, 30, (i) => `event-${i} ${"x".repeat(180)}`)
    const out = sessionSummaryContext(db, {})
    expect(out.truncated).toBe(true)
    expect(out.summary.length).toBeLessThanOrEqual(SESSION_SUMMARY_MAX_CHARS)
    expect(out.count).toBe(out.event_ids.length)
    expect(out.count).toBe(out.summary.split("\n").length)
    // Newest event survived; the oldest were dropped for the cap.
    expect(out.event_ids[out.event_ids.length - 1]).toBe(30)
    expect(out.event_ids[0]).toBeGreaterThan(1)
    expect(out.count).toBeLessThanOrEqual(SESSION_SUMMARY_MAX_EVENTS)
    db.close()
  })

  test("repo filter applies and secrets never reach the summary text", () => {
    const db = memDb()
    const insert = db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (?, ?, ?, ?, ?, ?, ?)")
    insert.run(1000, "shell", "command", "/repo", "/repo", "{}", "token=supersecret123 rotate")
    insert.run(1001, "shell", "command", "/other", "/other", "{}", "other repo event")
    const out = sessionSummaryContext(db, { repo: "/repo" })
    expect(out.count).toBe(1)
    expect(out.summary).not.toContain("supersecret123")
    expect(out.summary).not.toContain("other repo event")
    db.close()
  })
})

describe("parseSince", () => {
  test("ISO, epoch, relative", () => {
    const now = 1_735_689_600_000
    expect(parseSince("2025-01-01T00:00:00.000Z", now)).toBe(1_735_689_600_000)
    expect(parseSince(1_735_689_600_000, now)).toBe(1_735_689_600_000)
    expect(parseSince("1h", now)).toBe(now - 3_600_000)
    expect(parseSince("30m", now)).toBe(now - 1_800_000)
    expect(parseSince("7d", now)).toBe(now - 604_800_000)
    expect(parseSince("garbage", now)).toBeUndefined()
    expect(parseSince(undefined, now)).toBeUndefined()
    // Relative overflow: count alone, and count*unit, can exceed finite range;
    // the result must be undefined so CLI/MCP validation rejects it as invalid.
    expect(parseSince("9".repeat(400) + "d", now)).toBeUndefined()
    expect(parseSince("1" + "0".repeat(308) + "w", now)).toBeUndefined()
    // Epoch-seconds overflow: a finite input like -1e308 passes the input
    // finite check, but *1000 (seconds -> ms) overflows to -Infinity; the
    // result must likewise be undefined so CLI/MCP validation rejects it.
    expect(parseSince(-1e308, now)).toBeUndefined()
    expect(parseSince("-1e308", now)).toBeUndefined()
    expect(parseSince(-9e307, now)).toBeUndefined()
  })
})

describe("bounded text cuts", () => {
  test("safeCutIndex backs off one unit when the cut falls inside a surrogate pair", () => {
    const text = "a😀b" // a=0, high=1, low=2, b=3
    expect(safeCutIndex(text, 1)).toBe(1) // before the pair
    expect(safeCutIndex(text, 2)).toBe(1) // between the halves: drop the high half too
    expect(safeCutIndex(text, 3)).toBe(3) // after the pair
    expect(safeCutIndex("abc", -3)).toBe(0) // clamped
    expect(safeCutIndex("abc", 99)).toBe(3)
  })

  test("a malformed run of unpaired highs is trimmed whole, not one unit", () => {
    // Two consecutive highs: one backoff would still leave the slice ending on an orphan.
    expect(safeCutIndex("\uD800\uD800x", 1)).toBe(0)
    expect(safeCutIndex("\uD800\uD800x", 2)).toBe(0)
    expect(safeCutIndex("\uD800\uD800x", 3)).toBe(3) // the 'x' after the run makes the end clean
    expect(safeCutIndex("x\uD800", 2)).toBe(1) // a text ending on an orphan is trimmed too
    // The user-visible effect: the cut body never carries the orphan into the marked output.
    expect(truncateChars("\uD800\uD800x", 2)).toBe(TRUNCATION_MARKER)
  })

  test("truncateChars marks a long cut within the cap", () => {
    expect(truncateChars("short", 10)).toBe("short")
    const out = truncateChars("x".repeat(20), 10)
    expect(out).toBe(`${"x".repeat(9)}${TRUNCATION_MARKER}`)
    expect(out.length).toBe(10)
    // A cut that would leave one surrogate half backs off to the marker; a whole pair fits.
    expect(truncateChars("😀😀😀", 2)).toBe(TRUNCATION_MARKER)
    expect(truncateChars("😀😀😀", 3)).toBe(`😀${TRUNCATION_MARKER}`)
  })

  test("truncateChars never splits a surrogate pair at any budget", () => {
    const text = `😀🚀🧪${"a".repeat(10)}`
    for (let max = 1; max <= text.length + 2; max++) {
      const out = truncateChars(text, max)
      expect(hasLoneSurrogate(out)).toBe(false)
      expect(out.length).toBeLessThanOrEqual(max)
      if (max >= text.length) expect(out).toBe(text)
    }
  })
})

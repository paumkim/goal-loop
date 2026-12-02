import { describe, expect, test } from "bun:test"
import { normalizeShellEvent, parseJsonObject, parseTimestamp } from "../src/events.ts"

describe("parseJsonObject", () => {
  test("parses objects; rejects garbage, arrays, scalars, null", () => {
    expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 })
    expect(parseJsonObject("not json")).toBeNull()
    expect(parseJsonObject("[1,2]")).toBeNull()
    expect(parseJsonObject("42")).toBeNull()
    expect(parseJsonObject("null")).toBeNull()
    expect(parseJsonObject('"str"')).toBeNull()
    expect(parseJsonObject("")).toBeNull()
  })
})

describe("parseTimestamp", () => {
  test("epoch ms, epoch s, ISO-8601, invalid", () => {
    expect(parseTimestamp(1735689600000)).toBe(1735689600000)
    expect(parseTimestamp(1735689600000)).toBe(1735689600000)
    expect(parseTimestamp("2025-01-01T00:00:00.000Z")).toBe(1735689600000)
    expect(parseTimestamp("1735689600000")).toBe(1735689600000)
    expect(parseTimestamp("not a date")).toBeUndefined()
    expect(parseTimestamp(undefined)).toBeUndefined()
    expect(parseTimestamp(Number.NaN)).toBeUndefined()
  })
})

describe("normalizeShellEvent", () => {
  test("requires non-empty cmd; accepts cmd or command", () => {
    expect(normalizeShellEvent({})).toBeNull()
    expect(normalizeShellEvent({ cmd: "" })).toBeNull()
    expect(normalizeShellEvent({ cmd: "  " })).toBeNull()
    expect(normalizeShellEvent("not json")).toBeNull()
    expect(normalizeShellEvent(42)).toBeNull()
    expect(normalizeShellEvent(null)).toBeNull()
    expect(normalizeShellEvent({ cmd: "ls" })!.payload["cmd"]).toBe("ls")
    expect(normalizeShellEvent({ command: "ls" })!.payload["cmd"]).toBe("ls")
  })

  test("accepts raw JSON string input", () => {
    const event = normalizeShellEvent(JSON.stringify({ cmd: "ls", cwd: "/tmp", exit_code: 0, duration_ms: 5 }))
    expect(event?.payload["cmd"]).toBe("ls")
    expect(event?.payload["cwd"]).toBe("/tmp")
    expect(event?.payload["exit_code"]).toBe(0)
    expect(event?.payload["duration_ms"]).toBe(5)
  })

  test("drops unknown fields; wrong types are ignored", () => {
    const event = normalizeShellEvent({ cmd: "ls", exit_code: "zero", duration_ms: "x", evil: "y", extra: { a: 1 } })
    expect(event?.payload["exit_code"]).toBeUndefined()
    expect(event?.payload["duration_ms"]).toBeUndefined()
    expect(event?.payload["evil"]).toBeUndefined()
    expect(event?.payload["extra"]).toBeUndefined()
  })

  test("session id recognized in several spellings", () => {
    expect(normalizeShellEvent({ cmd: "ls", session: "s1" })!.payload["session"]).toBe("s1")
    expect(normalizeShellEvent({ cmd: "ls", session_id: "s2" })!.payload["session"]).toBe("s2")
    expect(normalizeShellEvent({ cmd: "ls", sessionId: "s3" })!.payload["session"]).toBe("s3")
  })

  test("secrets in cmd are scrubbed; never recorded raw", () => {
    const event = normalizeShellEvent({ cmd: "curl -H 'Authorization: Bearer abc123' API_TOKEN=zzz https://x", cwd: "/tmp" })
    const serialized = JSON.stringify(event)
    expect(serialized).not.toContain("abc123")
    expect(serialized).not.toContain("zzz")
  })

  test("timestamp defaults to now; provided timestamp honored", () => {
    const now = 1_735_689_600_000
    expect(normalizeShellEvent({ cmd: "ls" }, [], now)!.ts).toBe(now)
    expect(normalizeShellEvent({ cmd: "ls", timestamp: 1234 }, [], now)!.ts).toBe(1234)
  })

  test("summary is compact and capped", () => {
    const event = normalizeShellEvent({ cmd: "x".repeat(5000), exit_code: 1, duration_ms: 12 })
    expect(event!.summary.length).toBeLessThanOrEqual(160)
    expect(event!.payload["cmd"]).toHaveLength(4096) // capped + marker
  })
})

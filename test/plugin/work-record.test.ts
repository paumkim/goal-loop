import { describe, expect, test } from "bun:test"
import { keyFor, parseRecord, RECORD_PREFIX } from "../../src/plugin/goal-loop/work-record.ts"
import { EMPTY_MODEL_HEALTH } from "../../src/plugin/goal-loop/work-model.ts"

const SESSION = "ses_record"
const KEY = keyFor(SESSION)
const stored = (overrides: Record<string, unknown> = {}) => ({ version: 1, sessionID: SESSION, reportSeen: false, armedAtMs: 1_000, ...overrides })
const rejects = (value: unknown) => expect(parseRecord(KEY, value)).toBeUndefined()

describe("keyFor", () => {
  test("namespaces the session under the record prefix", () => {
    expect(RECORD_PREFIX).toBe("work/v1/")
    expect(KEY).toBe("work/v1/ses_record")
  })
})

describe("parseRecord accepts", () => {
  test("a minimal record parses with every optional field absent", () => {
    expect(parseRecord(KEY, stored())).toEqual({
      version: 1,
      sessionID: SESSION,
      reportSeen: false,
      idleSinceMs: undefined,
      armedAtMs: 1_000,
      stepIndex: undefined,
      exhaustedStreak: undefined,
      blockedReportStreak: undefined,
      modelHealth: EMPTY_MODEL_HEALTH,
    })
  })

  test("zero is a valid value for every numeric optional field", () => {
    expect(parseRecord(KEY, stored({ idleSinceMs: 0, stepIndex: 0, exhaustedStreak: 0, blockedReportStreak: 0 }))).toMatchObject({ idleSinceMs: 0, stepIndex: 0, exhaustedStreak: 0, blockedReportStreak: 0 })
  })

  test("a full record round-trips, durable health included", () => {
    const health = {
      strikes: 1,
      strikeKey: "p1/m1",
      marks: [{ key: "p1/m1", scope: "model" as const, untilMs: 5, reason: "usage limit" }],
      blockedUntilMs: 6,
      notified: true,
      selectedRef: "p1/m1#high",
    }
    const record = stored({ reportSeen: true, idleSinceMs: 5, stepIndex: 3, exhaustedStreak: 2, blockedReportStreak: 1, modelHealth: health })
    expect(parseRecord(KEY, record)).toMatchObject({ reportSeen: true, idleSinceMs: 5, stepIndex: 3, exhaustedStreak: 2, blockedReportStreak: 1, modelHealth: health })
  })

  test("invalid health reads as healthy instead of rejecting the record", () => {
    // The arm outranks this cache: a corrupt health blob must not silently end the loop.
    for (const modelHealth of ["nope", 42, { strikes: -1, marks: "nope" }]) {
      expect(parseRecord(KEY, stored({ modelHealth }))?.modelHealth).toEqual(EMPTY_MODEL_HEALTH)
    }
  })

  test("unknown extra fields are ignored", () => {
    expect(parseRecord(KEY, stored({ future: true }))?.sessionID).toBe(SESSION)
  })
})

describe("parseRecord rejects", () => {
  test("non-record carriers", () => {
    for (const carrier of [undefined, null, "record", 7, [stored()]]) rejects(carrier)
  })

  test("a missing or malformed header field", () => {
    for (const overrides of [
      { version: 0 },
      { version: 2 },
      { version: "1" },
      { version: undefined },
      { sessionID: undefined },
      { sessionID: 42 },
      { reportSeen: undefined },
      { reportSeen: "false" },
      { armedAtMs: undefined },
      { armedAtMs: "1000" },
      { armedAtMs: Number.NaN },
      { armedAtMs: Number.POSITIVE_INFINITY },
    ]) rejects(stored(overrides))
  })

  test("the key suffix must equal the body session id", () => {
    rejects(stored({ sessionID: "ses_other" }))
    rejects(stored({ sessionID: `${SESSION}/extra` }))
    expect(parseRecord(keyFor("ses_other"), stored())).toBeUndefined()
    expect(parseRecord(SESSION, stored())).toBeUndefined()
  })

  test("the key must sit under the record prefix", () => {
    // Only the suffix used to be compared, so a same-length foreign namespace parsed.
    expect(parseRecord(`goal${RECORD_PREFIX.slice(4)}${SESSION}`, stored())).toBeUndefined()
    expect(parseRecord(`x${KEY}`, stored())).toBeUndefined()
    expect(parseRecord(RECORD_PREFIX.slice(0, -1), stored())).toBeUndefined()
    expect(parseRecord("", stored())).toBeUndefined()
  })

  test("a present but malformed optional number", () => {
    for (const overrides of [
      { idleSinceMs: null },
      { idleSinceMs: "5" },
      { idleSinceMs: Number.NaN },
      { idleSinceMs: Number.POSITIVE_INFINITY },
      { stepIndex: -1 },
      { stepIndex: "1" },
      { stepIndex: Number.NaN },
      { stepIndex: Number.POSITIVE_INFINITY },
      { exhaustedStreak: -1 },
      { exhaustedStreak: "2" },
      { exhaustedStreak: Number.NaN },
      { exhaustedStreak: Number.POSITIVE_INFINITY },
      { blockedReportStreak: -1 },
      { blockedReportStreak: "2" },
      { blockedReportStreak: Number.NaN },
      { blockedReportStreak: Number.POSITIVE_INFINITY },
    ]) rejects(stored(overrides))
  })

  test("one malformed optional number rejects even when the other is valid", () => {
    rejects(stored({ stepIndex: 2, exhaustedStreak: -1 }))
    rejects(stored({ stepIndex: -1, exhaustedStreak: 2 }))
    expect(parseRecord(KEY, stored({ stepIndex: 2, exhaustedStreak: 1 }))).toBeDefined()
  })
})

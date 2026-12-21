import { describe, expect, test } from "bun:test"
import { keyFor, parseRecord, RECORD_PREFIX } from "../../src/plugin/goal-loop/work-record.ts"
import { EMPTY_MODEL_HEALTH } from "../../src/plugin/goal-loop/work-model.ts"
import { WORK_REPORT_KEY_HISTORY_LIMIT } from "../../src/plugin/goal-loop/work-report-keys.ts"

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
      beltLength: undefined,
      flow: undefined,
      flowFallback: undefined,
      recentReportKeys: undefined,
      lastReportKey: undefined,
      modelHealth: EMPTY_MODEL_HEALTH,
    })
  })

  test("zero is a valid value for every numeric optional field", () => {
    expect(parseRecord(KEY, stored({ idleSinceMs: 0, stepIndex: 0, exhaustedStreak: 0, blockedReportStreak: 0, beltLength: 0 }))).toMatchObject({ idleSinceMs: 0, stepIndex: 0, exhaustedStreak: 0, blockedReportStreak: 0, beltLength: 0 })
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
    const record = stored({ reportSeen: true, idleSinceMs: 5, stepIndex: 3, exhaustedStreak: 2, blockedReportStreak: 1, modelHealth: health, beltLength: 2, flow: "rea", flowFallback: { fromKey: "rea", to: "maintain" }, recentReportKeys: ["turn-1", "turn-2"], lastReportKey: "turn-2" })
    expect(parseRecord(KEY, record)).toMatchObject({ reportSeen: true, idleSinceMs: 5, stepIndex: 3, exhaustedStreak: 2, blockedReportStreak: 1, modelHealth: health, beltLength: 2, flow: "rea", flowFallback: { fromKey: "rea", to: "maintain" }, recentReportKeys: ["turn-1", "turn-2"], lastReportKey: "turn-2" })
  })

  test("a durable stopped marker parses without changing legacy records", () => {
    expect(parseRecord(KEY, stored({ stopped: true }))).toMatchObject({ stopped: true })
    expect(parseRecord(KEY, stored({ stopped: false }))).toMatchObject({ stopped: false })
    expect(parseRecord(KEY, stored())).not.toHaveProperty("stopped")
  })

  test("a legacy lastReportKey migrates into the bounded recent-key history", () => {
    expect(parseRecord(KEY, stored({ lastReportKey: "turn-old" }))).toMatchObject({
      recentReportKeys: ["turn-old"],
      lastReportKey: "turn-old",
    })
  })

  test("merging a legacy key keeps the recent-key history bounded", () => {
    const recentReportKeys = Array.from({ length: WORK_REPORT_KEY_HISTORY_LIMIT }, (_, index) => `turn-${index}`)
    const parsed = parseRecord(KEY, stored({ recentReportKeys, lastReportKey: "turn-new" }))
    expect(parsed?.recentReportKeys).toHaveLength(WORK_REPORT_KEY_HISTORY_LIMIT)
    expect(parsed?.recentReportKeys?.at(-1)).toBe("turn-new")
    expect(parsed?.recentReportKeys).not.toContain("turn-0")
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
      { armedAtMs: -1 },
    ]) rejects(stored(overrides))
  })

  test("matching key and body reject an invalid session id", () => {
    for (const sessionID of ["", "not-a-session", "ses_bad/extra", `ses_${"a".repeat(125)}`]) {
      expect(parseRecord(keyFor(sessionID), stored({ sessionID }))).toBeUndefined()
    }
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
      { idleSinceMs: -1 },
      { stepIndex: -1 },
      { stepIndex: 1.5 },
      { stepIndex: "1" },
      { stepIndex: Number.NaN },
      { stepIndex: Number.POSITIVE_INFINITY },
      { exhaustedStreak: -1 },
      { exhaustedStreak: 1.5 },
      { exhaustedStreak: "2" },
      { exhaustedStreak: Number.NaN },
      { exhaustedStreak: Number.POSITIVE_INFINITY },
      { blockedReportStreak: -1 },
      { blockedReportStreak: 1.5 },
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

  test("malformed durable flow, belt, and report-key metadata rejects the record", () => {
    for (const overrides of [
      { flow: "" },
      { flow: 7 },
      { flowFallback: null },
      { flowFallback: { fromKey: "rea" } },
      { flowFallback: { fromKey: "", to: "maintain" } },
      { flowFallback: { fromKey: "rea", to: 7 } },
      { lastReportKey: 7 },
      { stopped: "yes" },
      { stopped: 0 },
      { stopped: null },
      { recentReportKeys: "turn-1" },
      { recentReportKeys: [1] },
      { recentReportKeys: new Array(1) },
      { recentReportKeys: Array(WORK_REPORT_KEY_HISTORY_LIMIT + 1).fill("turn") },
      { beltLength: -1 },
      { beltLength: 1.5 },
      { beltLength: Number.NaN },
    ]) rejects(stored(overrides))
  })
})

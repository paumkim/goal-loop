import { describe, expect, test } from "bun:test"
import type { GoalSnapshot, Notice } from "../../src/core/foundation/types.ts"
import {
  isGoalRecord,
  isGoalSnapshot,
  isRecord,
  isWindowsDrivePathOnPosix,
  parseChangedEvent,
  parseGetGoalOutput,
  parseGoalSnapshot,
  parseListGoalOutput,
  parseNotice,
  stripUndefined,
} from "../../src/core/coordinator/wire.ts"
import { isLive, VERIFY_EVIDENCE_MODES, VERIFY_CHECK_SOURCES, VERIFY_RUN_STATES, VERIFY_CHECK_TYPES } from "../../src/core/foundation/types.ts"
import { preserveCarriedFields, pruneSnapshotEntries } from "../../src/core/telemetry/entries.ts"
import { staleUnprovenSessionIDs, STALE_LIVE_ENTRY_MS } from "../../src/core/ui/hud.ts"

const snapshot = (): GoalSnapshot => ({
  version: 1,
  id: "goal-1",
  sessionID: "ses_test",
  directory: "/work/project",
  condition: "tests pass",
  status: "active",
  setAt: 1_000,
  startedAt: 1_000,
  turns: 2,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0.5, input: 10, output: 20, reasoning: 5, cacheRead: 1, cacheWrite: 2 },
  history: [{ turn: 1, verdict: "not_met", reason: "close", at: 900 }],
  elapsedMs: 60_000,
  evaluating: false,
  waiting: false,
})

const notice = (): Notice => ({ sessionID: "ses_test", kind: "achieved", level: "success", title: "Goal achieved", message: "done" })

/** Deep-clone and break one named top-level field, so each rejection case is explicit. */
const broken = (mutate: (draft: Record<string, unknown>) => void): Record<string, unknown> => {
  const draft: Record<string, unknown> = JSON.parse(JSON.stringify(snapshot()))
  mutate(draft)
  return draft
}

describe("isRecord", () => {
  test("accepts plain objects, rejects arrays, null and primitives", () => {
    expect(isRecord({})).toBe(true)
    expect(isRecord({ a: 1 })).toBe(true)
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
    expect(isRecord(undefined)).toBe(false)
    expect(isRecord("goal")).toBe(false)
    expect(isRecord(1)).toBe(false)
  })
})

describe("isWindowsDrivePathOnPosix", () => {
  test("a drive-letter path is foreign on every non-Windows family", () => {
    expect(isWindowsDrivePathOnPosix("C:\\work\\project", "linux")).toBe(true)
    expect(isWindowsDrivePathOnPosix("C:/work/project", "darwin")).toBe(true)
    expect(isWindowsDrivePathOnPosix("d:\\", "freebsd")).toBe(true)
  })

  test("it is a posix guard: on Windows the path is native, and posix paths are never flagged", () => {
    expect(isWindowsDrivePathOnPosix("C:\\work\\project", "win32")).toBe(false)
    expect(isWindowsDrivePathOnPosix("/work/project", "linux")).toBe(false)
    expect(isWindowsDrivePathOnPosix("relative/dir", "darwin")).toBe(false)
  })
})

describe("parseGoalSnapshot", () => {
  test("accepts a valid snapshot with spend and context meter fields", () => {
    const parsed = parseGoalSnapshot({ ...snapshot(), spend: { cost: 1, input: 2, output: 3, reasoning: 4, cacheRead: 5, cacheWrite: 6 }, contextSize: 95_000, contextLimit: 150_000 })
    expect(parsed?.sessionID).toBe("ses_test")
    expect(parsed?.spend?.cost).toBe(1)
    expect(parsed?.contextSize).toBe(95_000)
    expect(parsed?.contextLimit).toBe(150_000)
  })

  test("accepts a persisted failureLabel and tolerates its absence", () => {
    expect(parseGoalSnapshot({ ...snapshot(), status: "failed", failureLabel: "authentication failure" })?.failureLabel).toBe("authentication failure")
    expect(parseGoalSnapshot(snapshot())?.failureLabel).toBeUndefined()
  })

  test("accepts a persisted pauseCause (cap / stall / user / repeated_failure / usage_limit) and tolerates its absence", () => {
    for (const cause of ["cap", "stall", "user", "repeated_failure", "usage_limit"] as const) {
      expect(parseGoalSnapshot({ ...snapshot(), status: "paused", pauseCause: cause })?.pauseCause).toBe(cause)
    }
    expect(parseGoalSnapshot(snapshot())?.pauseCause).toBeUndefined()
  })

  test("accepts omitted optional fields (legacy records)", () => {
    expect(parseGoalSnapshot(snapshot())?.reason).toBeUndefined()
    expect(parseGoalSnapshot(snapshot())?.spend).toBeUndefined()
    expect(parseGoalSnapshot(snapshot())?.contextSize).toBeUndefined()
  })

  test("accepts an additive VerdictEntry sha and rejects non-string values when present", () => {
    const verdict = (sha?: unknown) => [{ turn: 1, verdict: "not_met" as const, reason: "r", at: 900, ...(sha === undefined ? {} : { sha }) }]
    expect(parseGoalSnapshot({ ...snapshot(), history: verdict("b".repeat(40)) })?.history[0]?.sha).toBe("b".repeat(40))
    expect(parseGoalSnapshot({ ...snapshot(), history: verdict(undefined) })?.history[0]?.sha).toBeUndefined()
    expect(parseGoalSnapshot({ ...snapshot(), history: verdict(91000) })).toBeUndefined()
  })

  test("accepts optional queued boolean and rejects malformed queued values", () => {
    expect(parseGoalSnapshot({ ...snapshot(), queued: true })?.queued).toBe(true)
    expect(parseGoalSnapshot({ ...snapshot(), queued: false })?.queued).toBe(false)
    expect(parseGoalSnapshot(snapshot())?.queued).toBeUndefined()
    expect(parseGoalSnapshot({ ...snapshot(), queued: "yes" })).toBeUndefined()
    expect(parseGoalSnapshot({ ...snapshot(), queued: 1 })).toBeUndefined()
    expect(parseGoalSnapshot({ ...snapshot(), queued: null })).toBeUndefined()
  })

  test("accepts a snapshot whose baseline is absent (the arm-time usage read failed)", () => {
    const parsed = parseGoalSnapshot(broken((d) => void delete d.baseline))
    expect(parsed?.sessionID).toBe("ses_test")
    expect(parsed?.baseline).toBeUndefined()
  })

  test("rejects each broken required field", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["not a record", {}],
      ["wrong version", broken((d) => void (d.version = 2))],
      ["missing id", broken((d) => void delete d.id)],
      ["empty sessionID", broken((d) => void (d.sessionID = ""))],
      ["missing directory", broken((d) => void delete d.directory)],
      ["missing condition", broken((d) => void delete d.condition)],
      ["unknown status", broken((d) => void (d.status = "running"))],
      ["non-numeric setAt", broken((d) => void (d.setAt = "1000"))],
      ["non-numeric turns", broken((d) => void (d.turns = "2"))],
      ["baseline with a string cost", broken((d) => void ((d.baseline as Record<string, unknown>).cost = "0.5"))],
      ["missing history (persisted core allows it, a snapshot must not)", broken((d) => void delete d.history)],
      ["history entry with an unknown verdict", broken((d) => void (d.history = [{ turn: 1, verdict: "done", reason: "r", at: 1 }]))],
      ["history entry with a non-numeric turn", broken((d) => void (d.history = [{ turn: "1", verdict: "met", reason: "r", at: 1 }]))],
      ["missing elapsedMs", broken((d) => void delete d.elapsedMs)],
      ["NaN elapsedMs", broken((d) => void (d.elapsedMs = Number.NaN))],
      ["non-boolean evaluating", broken((d) => void (d.evaluating = "no"))],
      ["non-boolean waiting", broken((d) => void (d.waiting = 1))],
    ]
    for (const [, value] of cases) expect(parseGoalSnapshot(value)).toBeUndefined()
  })

  test("rejects broken optional fields when present", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["contextSize as string", broken((d) => void (d.contextSize = "95k"))],
      ["spend with a string output", broken((d) => void (d.spend = { cost: 0, input: 0, output: "0", reasoning: 0, cacheRead: 0, cacheWrite: 0 }))],
      ["unknown reason type", broken((d) => void (d.reason = 42))],
      ["unknown pauseCause", broken((d) => void (d.pauseCause = "forever"))],
      ["non-string pauseCause", broken((d) => void (d.pauseCause = 3))],
      ["non-string failureLabel", broken((d) => void (d.failureLabel = 3))],
      ["unknown verdict", broken((d) => void (d.verdict = "sure"))],
      ["non-boolean queued", broken((d) => void (d.queued = "yes"))],
      ["negative historyDropped", broken((d) => void (d.historyDropped = -1))],
      ["string waitingSince", broken((d) => void (d.waitingSince = "soon"))],
      ["lastVerify with a string at", broken((d) => void (d.lastVerify = { command: "bun test", code: 0, at: "now" }))],
      ["unknown pendingEvaluation phase", broken((d) => void (d.pendingEvaluation = { turn: 1, tools: 0, condition: "c", phase: "later", at: 1 }))],
    ]
    for (const [, value] of cases) expect(parseGoalSnapshot(value)).toBeUndefined()
  })

  test("isGoalSnapshot agrees with parseGoalSnapshot", () => {
    expect(isGoalSnapshot(snapshot())).toBe(true)
    expect(isGoalSnapshot(broken((d) => void (d.status = "nope")))).toBe(false)
  })
})

describe("parseGetGoalOutput", () => {
  test("narrows { goal: snapshot } and { goal: null }", () => {
    expect(parseGetGoalOutput({ goal: snapshot() })?.goal).toEqual(snapshot())
    expect(parseGetGoalOutput({ goal: null })).toEqual({ goal: null })
    expect(parseGetGoalOutput({ goal: snapshot(), extra: "tolerated" })?.goal).toEqual(snapshot())
  })

  test("drops unusable payloads instead of caching garbage", () => {
    expect(parseGetGoalOutput(null)).toBeUndefined()
    expect(parseGetGoalOutput(undefined)).toBeUndefined()
    expect(parseGetGoalOutput("goal")).toBeUndefined()
    expect(parseGetGoalOutput([])).toBeUndefined()
    expect(parseGetGoalOutput({})).toBeUndefined()
    expect(parseGetGoalOutput({ goal: "garbage" })).toBeUndefined()
    expect(parseGetGoalOutput({ goal: { version: 1 } })).toBeUndefined()
  })
})

describe("parseListGoalOutput", () => {
  test("accepts the envelope and keeps every valid goal", () => {
    const second = { ...snapshot(), id: "goal-2", sessionID: "ses_2" }
    expect(parseListGoalOutput({ goals: [snapshot(), second] })).toEqual([snapshot(), second])
    expect(parseListGoalOutput({ goals: [] })).toEqual([])
  })

  test("drops malformed entries one by one instead of hiding the whole list", () => {
    const second = { ...snapshot(), id: "goal-2", sessionID: "ses_2" }
    const out = parseListGoalOutput({ goals: [snapshot(), { id: 42 }, null, "active", second] })
    expect(out?.map((goal) => goal.id)).toEqual(["goal-1", "goal-2"])
  })

  test("returns undefined only when the envelope itself is unrecognizable", () => {
    expect(parseListGoalOutput(null)).toBeUndefined()
    expect(parseListGoalOutput(undefined)).toBeUndefined()
    expect(parseListGoalOutput("goals")).toBeUndefined()
    expect(parseListGoalOutput([])).toBeUndefined()
    expect(parseListGoalOutput({})).toBeUndefined()
    expect(parseListGoalOutput({ goals: "none" })).toBeUndefined()
  })
})

describe("parseChangedEvent", () => {
  test("narrows sessionID and goal", () => {
    expect(parseChangedEvent({ sessionID: "ses_a", goal: snapshot() })).toEqual({ sessionID: "ses_a", goal: snapshot() })
    expect(parseChangedEvent({ sessionID: "ses_a", goal: null })).toEqual({ sessionID: "ses_a", goal: null })
    // An absent goal key is dropped with the event (an explicit null is the only clear signal);
    // narrowing undefined to null here would blank a live entry on a malformed payload.
    expect(parseChangedEvent({ sessionID: "ses_a" })).toBeUndefined()
  })

  test("drops the event when sessionID is missing or malformed", () => {
    expect(parseChangedEvent(null)).toBeUndefined()
    expect(parseChangedEvent({})).toBeUndefined()
    expect(parseChangedEvent({ sessionID: 7, goal: null })).toBeUndefined()
    expect(parseChangedEvent({ sessionID: "", goal: null })).toBeUndefined()
  })

  test("drops a present-but-malformed snapshot rather than blanking the entry", () => {
    expect(parseChangedEvent({ sessionID: "ses_a", goal: { version: 1 } })).toBeUndefined()
    expect(parseChangedEvent({ sessionID: "ses_a", goal: "active" })).toBeUndefined()
    expect(parseChangedEvent({ sessionID: "ses_a", goal: 0 })).toBeUndefined()
  })
})

describe("the dropped `changed` event and the terminal re-pull (EU)", () => {
  /** The snapshot the server emits at finish: status flipped to achieved, evaluating cleared, endedAt set, final spend folded in. */
  const achievedSnapshot = (): GoalSnapshot => ({
    ...snapshot(),
    status: "achieved",
    reason: "the condition is met",
    endedAt: 61_000,
    turns: 1,
    elapsedMs: 60_000,
    evaluating: false,
    waiting: false,
    final: { cost: 0.75, input: 15, output: 25, reasoning: 5, cacheRead: 1, cacheWrite: 2 },
  })
  /** The snapshot the TUI caches at the moment the evaluator STARTS: still active, evaluating — the screenshot's strand. */
  const checkingSnapshot = (): GoalSnapshot => ({ ...snapshot(), evaluating: true })
  test("the terminal payload the server emits at finish parses — a lost event, not a malformed one, is what stranded the pill", () => {
    const event = parseChangedEvent({ sessionID: "ses_test", goal: achievedSnapshot() })
    expect(event?.goal?.status).toBe("achieved")
    expect(event?.goal && isLive(event.goal.status)).toBe(false)
  })

  test("the stale guard's re-pull converges the cache: pre-terminal entry replaced, live predicate disarmed", () => {
    const parsed = parseGetGoalOutput({ goal: achievedSnapshot() })
    expect(parsed).toBeDefined()
    const merged = preserveCarriedFields(checkingSnapshot(), parsed!.goal)
    const entries = pruneSnapshotEntries({ ses_test: { goal: merged, receivedAt: 2_000_000 } }, undefined)
    expect(merged && isLive(merged.status)).toBe(false)
    expect(entries["ses_test"]?.goal?.status).toBe("achieved")
    expect(staleUnprovenSessionIDs(entries, 2_000_000 + STALE_LIVE_ENTRY_MS)).toEqual([])
  })

  test("the intake's live→terminal transition fires on a re-pulled terminal snapshot (ack pill arms, live chrome disarms)", () => {
    const previous = checkingSnapshot()
    const merged = preserveCarriedFields(previous, achievedSnapshot())
    expect(isLive(previous.status)).toBe(true)
    expect(merged && !isLive(merged.status) && merged.status !== "cleared").toBe(true)
  })

  test("a malformed terminal payload is dropped whole — and the stale predicate keeps flagging the session for the next tick", () => {
    const broken = { ...achievedSnapshot(), turns: Number.NaN }
    expect(parseChangedEvent({ sessionID: "ses_test", goal: broken })).toBeUndefined()
    const entries = { ses_test: { goal: checkingSnapshot(), receivedAt: 1_000 } }
    expect(staleUnprovenSessionIDs(entries, 1_000 + STALE_LIVE_ENTRY_MS)).toEqual(["ses_test"])
  })

  test("a null re-pull (the server cleared the goal) is retained as a re-pull target — a later cross-process re-arm is still noticed", () => {
    const parsed = parseGetGoalOutput({ goal: null })
    expect(parsed).toEqual({ goal: null })
    const merged = preserveCarriedFields(checkingSnapshot(), parsed!.goal)
    expect(merged).toBeNull()
    const entries = pruneSnapshotEntries({ ses_test: { goal: merged, receivedAt: 2_000_000 } }, undefined)
    expect(entries["ses_test"]?.goal).toBeNull()
    expect(staleUnprovenSessionIDs(entries, 2_000_000 + STALE_LIVE_ENTRY_MS)).toEqual(["ses_test"])
  })
})

describe("parseNotice", () => {
  test("narrows a valid notice of every level", () => {
    for (const level of ["info", "success", "warning", "error"] as const) {
      const parsed = parseNotice({ ...notice(), level })
      expect(parsed?.level).toBe(level)
    }
    expect(parseNotice(notice())).toEqual(notice())
  })

  test("accepts every notice kind the server emits", () => {
    for (const kind of ["set", "status", "cleared", "achieved", "impossible", "paused", "resumed", "retry", "failed", "checkin", "error", "compact", "loop"] as const) {
      expect(parseNotice({ ...notice(), kind })?.kind).toBe(kind)
    }
  })

  test("drops malformed notices", () => {
    expect(parseNotice(null)).toBeUndefined()
    expect(parseNotice("notice")).toBeUndefined()
    expect(parseNotice({ ...notice(), sessionID: "" })).toBeUndefined()
    expect(parseNotice({ ...notice(), sessionID: 42 })).toBeUndefined()
    expect(parseNotice({ ...notice(), kind: "exploded" })).toBeUndefined()
    expect(parseNotice({ ...notice(), level: "critical" })).toBeUndefined()
    expect(parseNotice({ ...notice(), title: 7 })).toBeUndefined()
    expect(parseNotice({ ...notice(), message: null })).toBeUndefined()
  })
})

describe("contextSize", () => {
  test("passes through the snapshot parser unchanged", () => {
    const parsed = parseGoalSnapshot({ ...snapshot(), contextSize: 95_000 })
    expect(parsed?.contextSize).toBe(95_000)
  })

  test("an absent field stays absent", () => {
    const parsed = parseGoalSnapshot(snapshot())
    expect(parsed?.contextSize).toBeUndefined()
  })

  test("non-numeric values are rejected", () => {
    expect(parseGoalSnapshot({ ...snapshot(), contextSize: "95k" })).toBeUndefined()
  })
})

describe("zero-work verdict entries", () => {
  const withTools = (value?: unknown) => ({
    ...snapshot(),
    history: [{ turn: 1, verdict: "met" as const, reason: "already held at HEAD", at: 100, ...(value === undefined ? {} : { toolCalls: value }) }],
  })

  test("an additive VerdictEntry toolCalls is accepted when present", () => {
    expect(parseGoalSnapshot(withTools(0))?.history[0]?.toolCalls).toBe(0)
    expect(parseGoalSnapshot(withTools(7))?.history[0]?.toolCalls).toBe(7)
  })

  test("toolCalls may be absent and broken values are rejected", () => {
    expect(parseGoalSnapshot(withTools(undefined))?.history[0]?.toolCalls).toBeUndefined()
    expect(parseGoalSnapshot(withTools(Number.NaN))).toBeUndefined()
    expect(parseGoalSnapshot(withTools("0"))).toBeUndefined()
  })
})

describe("per-turn spend on verdict entries", () => {
  const spendSnapshot = (spend?: unknown) => ({
    ...snapshot(),
    history: [{ turn: 1, verdict: "not_met" as const, reason: "not yet", at: 900, ...(spend === undefined ? {} : { spend }) }],
  })
  const fullSpend = { cost: 0.42, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

  test("an additive VerdictEntry spend is accepted when present", () => {
    expect(parseGoalSnapshot(spendSnapshot(fullSpend as never))?.history[0]?.spend?.cost).toBe(0.42)
  })

  test("a broken or partial spend is rejected", () => {
    expect(parseGoalSnapshot(spendSnapshot("0.42"))).toBeUndefined()
    expect(parseGoalSnapshot(spendSnapshot({ cost: Number.NaN, input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 }))).toBeUndefined()
    expect(parseGoalSnapshot(spendSnapshot({ cost: 1 }))).toBeUndefined()
  })
})

describe("verification evidence on verdict entries", () => {
  const withVerify = (verify?: unknown) => ({
    ...snapshot(),
    history: [{ turn: 1, verdict: "met" as const, reason: "done", at: 900, ...(verify === undefined ? {} : { verify }) }],
  })

  test("an additive VerdictEntry verify record is accepted when present", () => {
    expect(parseGoalSnapshot(withVerify({ command: "bun run check", code: 0, tail: "ok" }))?.history[0]?.verify).toEqual({ command: "bun run check", code: 0, tail: "ok" })
    expect(parseGoalSnapshot(withVerify({ command: "bun run check", code: null, timedOut: true }))?.history[0]?.verify).toEqual({ command: "bun run check", code: null, timedOut: true })
  })

  test("verify may be absent and malformed values are rejected", () => {
    expect(parseGoalSnapshot(withVerify(undefined))?.history[0]?.verify).toBeUndefined()
    expect(parseGoalSnapshot(withVerify("ok"))).toBeUndefined()
    expect(parseGoalSnapshot(withVerify({ command: 1, code: 0 }))).toBeUndefined()
    expect(parseGoalSnapshot(withVerify({ command: "bun run check", code: "0" }))).toBeUndefined()
    expect(parseGoalSnapshot(withVerify({ command: "bun run check", code: 0, timedOut: "yes" }))).toBeUndefined()
    expect(parseGoalSnapshot(withVerify({ command: "bun run check", code: 0, tail: 7 }))).toBeUndefined()
  })
})

describe("verification matrix on verdict entries", () => {
  const check = (): Record<string, unknown> => ({ id: "lint", type: "lint", command: "bun run lint", required: true, scoped: true, pass: true, code: 0 })
  const timing = (): Record<string, unknown> => ({ totalMs: 12, concurrency: 2, parallel: true, reused: 1, executed: 0, skipped: 0 })
  const matrix = (): Record<string, unknown> => ({ profile: "default", broadGoal: false, pass: true, checks: [check()], missing: [] })
  const withMatrix = (verification: unknown) => ({
    ...snapshot(),
    history: [{ turn: 1, verdict: "met" as const, reason: "done", at: 900, verification }],
  })
  const withLast = (lastVerification: unknown) => ({ ...snapshot(), lastVerification })

  test("accepts a matrix carrying every optional field (check, coverage, timing, malformed goal checks)", () => {
    const full = {
      profile: "broad",
      broadGoal: true,
      pass: false,
      checks: [{
        ...check(),
        label: "Lint",
        source: "goal-declared",
        evidenceMode: "either",
        runState: "reused",
        scopeDecision: "in scope",
        nextAction: "fix lint",
        durationMs: 12,
        reused: true,
        reusedFrom: "lint@turn1",
        parallel: true,
        concurrency: 2,
        skipped: false,
        timedOut: false,
        tail: "2 problems",
        reason: "failed",
        artifactPatterns: ["ok"],
        artifactMatched: ["ok"],
        artifactMissing: [],
        executionMode: "reused-command",
      }],
      missing: ["lint"],
      coverageReasons: ["required scoped check missing"],
      timing: timing(),
      malformedGoalChecks: [{ raw: 'verify: type=bogus cmd="x"', reason: "unknown type" }],
    }
    const parsed = parseGoalSnapshot(withMatrix(full))?.history[0]?.verification
    expect(parsed?.profile).toBe("broad")
    expect(parsed?.checks[0]?.executionMode).toBe("reused-command")
    expect(parsed?.timing?.reused).toBe(1)
    expect(parsed?.malformedGoalChecks?.[0]?.raw).toContain("bogus")
    expect(parseGoalSnapshot(withLast({ ...full, at: 1_234 }))?.lastVerification?.at).toBe(1_234)
  })

  test("rejects each malformed optional check field", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["label", { label: 1 }],
      ["timedOut", { timedOut: "yes" }],
      ["tail", { tail: 2 }],
      ["reason", { reason: 1 }],
      ["source", { source: "elsewhere" }],
      ["evidenceMode", { evidenceMode: "narrative" }],
      ["runState", { runState: "queued" }],
      ["scopeDecision", { scopeDecision: 1 }],
      ["nextAction", { nextAction: 1 }],
      ["durationMs", { durationMs: "5" }],
      ["reused", { reused: "yes" }],
      ["reusedFrom", { reusedFrom: 1 }],
      ["parallel", { parallel: "yes" }],
      ["concurrency", { concurrency: "2" }],
      ["skipped", { skipped: 1 }],
      ["artifactPatterns", { artifactPatterns: "ok" }],
      ["artifactMatched", { artifactMatched: [1] }],
      ["artifactMissing", { artifactMissing: "ok" }],
      ["executionMode", { executionMode: "cached" }],
    ]
    for (const [, patch] of cases) expect(parseGoalSnapshot(withMatrix({ ...matrix(), checks: [{ ...check(), ...patch }] }))).toBeUndefined()
  })

  test("rejects a check whose required field is broken or whose type is unknown", () => {
    const cases: Array<Record<string, unknown>> = [
      { ...check(), id: 1 },
      { ...check(), type: "coverage" },
      { ...check(), command: 1 },
      { ...check(), required: "yes" },
      { ...check(), scoped: "yes" },
      { ...check(), pass: "yes" },
      { id: "lint", type: "lint", command: "bun run lint", required: true, scoped: true, pass: true },
      { ...check(), code: "0" },
    ]
    for (const checkValue of cases) expect(parseGoalSnapshot(withMatrix({ ...matrix(), checks: [checkValue] }))).toBeUndefined()
  })

  test("rejects a matrix whose envelope, coverage reasons, timing or malformed goal checks are malformed", () => {
    const cases: unknown[] = [
      "ok",
      { ...matrix(), profile: 1 },
      { ...matrix(), broadGoal: "no" },
      { ...matrix(), pass: 1 },
      { ...matrix(), checks: "lint" },
      { ...matrix(), checks: [null] },
      { ...matrix(), missing: [1] },
      { ...matrix(), coverageReasons: "ok" },
      { ...matrix(), coverageReasons: [1] },
      { ...matrix(), timing: { ...timing(), skipped: undefined } },
      { ...matrix(), timing: { ...timing(), parallel: "yes" } },
      { ...matrix(), malformedGoalChecks: "x" },
      { ...matrix(), malformedGoalChecks: [{}] },
      { ...matrix(), malformedGoalChecks: [{ raw: "x", reason: 1 }] },
    ]
    for (const matrixValue of cases) expect(parseGoalSnapshot(withMatrix(matrixValue))).toBeUndefined()
  })

  test("lastVerification is the same matrix plus a numeric at", () => {
    expect(parseGoalSnapshot(withLast(matrix()))).toBeUndefined()
    expect(parseGoalSnapshot(withLast({ ...matrix(), at: "1" }))).toBeUndefined()
    expect(parseGoalSnapshot(withLast({ ...matrix(), at: 1 }))?.lastVerification?.profile).toBe("default")
  })
})

describe("pendingEvaluation guard", () => {
  const pending = (): Record<string, unknown> => ({ turn: 1, tools: 2, condition: "tests pass", phase: "evaluate", at: 3 })
  const withPending = (pendingEvaluation: unknown) => ({ ...snapshot(), pendingEvaluation })

  test("accepts both recorded phases", () => {
    expect(parseGoalSnapshot(withPending(pending()))?.pendingEvaluation?.phase).toBe("evaluate")
    expect(parseGoalSnapshot(withPending({ ...pending(), phase: "continue" }))?.pendingEvaluation?.phase).toBe("continue")
  })

  test("rejects an unknown phase and every malformed field", () => {
    const cases: unknown[] = [
      "evaluate",
      { ...pending(), phase: "done" },
      { ...pending(), turn: "1" },
      { ...pending(), tools: Number.NaN },
      { ...pending(), condition: 1 },
      { ...pending(), at: "3" },
      { turn: 1, tools: 2, condition: "tests pass", phase: "evaluate" },
    ]
    for (const pendingValue of cases) expect(parseGoalSnapshot(withPending(pendingValue))).toBeUndefined()
  })
})

describe("optional GoalSnapshot fields (historyDropped, lastVerify, waitingSince)", () => {
  test("accepts valid additive fields and tolerates their absence", () => {
    const lastVerify = { command: "bun run check", code: 0, at: 1_234 }
    const parsed = parseGoalSnapshot({
      ...snapshot(),
      historyDropped: 2,
      lastVerify,
      waitingSince: 9_999,
    })
    expect(parsed?.historyDropped).toBe(2)
    expect(parsed?.lastVerify).toEqual(lastVerify)
    expect(parsed?.waitingSince).toBe(9_999)

    const bare = parseGoalSnapshot(snapshot())
    expect(bare?.historyDropped).toBeUndefined()
    expect(bare?.lastVerify).toBeUndefined()
    expect(bare?.waitingSince).toBeUndefined()
  })

  test("accepts boundary values for dropped counters and lastVerify", () => {
    expect(parseGoalSnapshot({ ...snapshot(), historyDropped: 0 })?.historyDropped).toBe(0)
    expect(parseGoalSnapshot({
      ...snapshot(),
      lastVerify: { command: "bun test", code: null, timedOut: true, tail: "timed out", at: 42 },
    })?.lastVerify).toEqual({ command: "bun test", code: null, timedOut: true, tail: "timed out", at: 42 })
    expect(parseGoalSnapshot({
      ...snapshot(),
      lastVerify: { command: "bun test", code: 1, timedOut: false, at: 42 },
    })?.lastVerify).toEqual({ command: "bun test", code: 1, timedOut: false, at: 42 })
  })

  test("rejects malformed dropped counters and waitingSince", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["historyDropped as string", { ...snapshot(), historyDropped: "2" }],
      ["historyDropped as NaN", { ...snapshot(), historyDropped: Number.NaN }],
      ["historyDropped negative", { ...snapshot(), historyDropped: -1 }],
      ["waitingSince as string", { ...snapshot(), waitingSince: "9999" }],
      ["waitingSince NaN", { ...snapshot(), waitingSince: Number.NaN }],
    ]
    for (const [, value] of cases) expect(parseGoalSnapshot(value)).toBeUndefined()
  })

  test("rejects malformed lastVerify values", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["lastVerify not object", { ...snapshot(), lastVerify: "ok" }],
      ["lastVerify missing command", { ...snapshot(), lastVerify: { code: 0, at: 1 } }],
      ["lastVerify non-string command", { ...snapshot(), lastVerify: { command: 1, code: 0, at: 1 } }],
      ["lastVerify missing code", { ...snapshot(), lastVerify: { command: "bun test", at: 1 } }],
      ["lastVerify invalid code type", { ...snapshot(), lastVerify: { command: "bun test", code: "0", at: 1 } }],
      ["lastVerify NaN code", { ...snapshot(), lastVerify: { command: "bun test", code: Number.NaN, at: 1 } }],
      ["lastVerify missing at", { ...snapshot(), lastVerify: { command: "bun test", code: 0 } }],
      ["lastVerify non-numeric at", { ...snapshot(), lastVerify: { command: "bun test", code: 0, at: "1" } }],
      ["lastVerify non-boolean timedOut", { ...snapshot(), lastVerify: { command: "bun test", code: 0, at: 1, timedOut: "yes" } }],
      ["lastVerify non-string tail", { ...snapshot(), lastVerify: { command: "bun test", code: 0, at: 1, tail: 7 } }],
    ]
    for (const [, value] of cases) expect(parseGoalSnapshot(value)).toBeUndefined()
  })
})

describe("stripUndefined (RPC payload strict-JSON hygiene)", () => {
  test("drops explicit-undefined keys recursively and keeps null and real values", () => {
    const dirty = {
      version: 1,
      condition: "work",
      endedAt: undefined,
      pauseCause: undefined,
      verdict: null,
      baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: undefined, cacheWrite: 2 },
      history: [
        { turn: 1, verdict: "met", reason: "done", at: 5, toolCalls: undefined },
        { turn: 2, verdict: "not_met", reason: "close", at: 9 },
      ],
      nested: { a: undefined, b: [1, undefined, { c: undefined, d: 4 }] },
    }
    const clean = stripUndefined(dirty) as Record<string, unknown>
    expect("endedAt" in clean).toBe(false)
    expect("pauseCause" in clean).toBe(false)
    expect("cacheRead" in (clean.baseline as Record<string, unknown>)).toBe(false)
    expect(clean.verdict).toBeNull()
    expect(clean.baseline).toEqual({ cost: 0, input: 0, output: 0, reasoning: 0, cacheWrite: 2 })
    expect((clean.history as unknown[])[0]).toEqual({ turn: 1, verdict: "met", reason: "done", at: 5 })
    expect((clean.history as unknown[])[1]).toEqual({ turn: 2, verdict: "not_met", reason: "close", at: 9 })
    expect("a" in (clean.nested as Record<string, unknown>)).toBe(false)
    expect((clean.nested as Record<string, unknown>).b).toEqual([1, undefined, { d: 4 }])
    expect(JSON.stringify(clean)).not.toContain("undefined")
  })

  test("a snapshot with the exact shapes that produced the 500 survives strict JSON validation", () => {
    const dirty = {
      ...snapshot(),
      pauseCause: undefined,
      waitingSince: undefined,
      nested: { a: undefined, b: [1, 2] },
    }
    const clean = stripUndefined(dirty)
    expect(JSON.parse(JSON.stringify(clean))).toEqual(clean as Record<string, unknown>)
    expect(parseGoalSnapshot(clean)).toBeDefined()
  })

  test("non-plain objects pass through and arrays are mapped element-wise", () => {
    const date = new Date(0)
    const out = stripUndefined([undefined, { a: undefined, b: date, c: null }, "x"]) as unknown[]
    expect(out[0]).toBeUndefined()
    expect(out[1]).toEqual({ b: date, c: null })
    expect(out[2]).toBe("x")
  })
})

describe("canonical runtime verify sets", () => {
  test("the shared sets hold exactly the literals the unions allow", () => {
    expect([...VERIFY_CHECK_TYPES].sort()).toEqual(["build", "custom", "goal-declared", "lint", "smoke", "tests", "typecheck"])
    expect([...VERIFY_EVIDENCE_MODES].sort()).toEqual(["artifact", "command", "either"])
    expect([...VERIFY_CHECK_SOURCES].sort()).toEqual(["configured", "goal-declared", "legacy"])
    expect([...VERIFY_RUN_STATES].sort()).toEqual(["artifact", "executed", "reused", "skipped"])
  })
})

describe("revoked-proxy carriers read as absent instead of throwing", () => {
  const revokedArray = () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    return handle.proxy
  }
  const withVerification = (verification: Record<string, unknown>) => ({
    ...snapshot(),
    history: [{ turn: 1, verdict: "met" as const, reason: "done", at: 900, verification }],
  })
  const matrix = { profile: "default", broadGoal: false, pass: true, checks: [], missing: [] }

  test("a revoked goals envelope is unrecognizable, not a throw", () => {
    expect(parseListGoalOutput({ goals: revokedArray() })).toBeUndefined()
  })

  test("a revoked history fails the record and snapshot guards", () => {
    expect(isGoalRecord({ ...snapshot(), history: revokedArray() })).toBe(false)
    expect(parseGoalSnapshot({ ...snapshot(), history: revokedArray() })).toBeUndefined()
  })

  test("revoked verification arrays fail the matrix guard", () => {
    expect(parseGoalSnapshot(withVerification({ ...matrix, checks: revokedArray() }))).toBeUndefined()
    expect(parseGoalSnapshot(withVerification({ ...matrix, missing: revokedArray() }))).toBeUndefined()
    expect(parseGoalSnapshot(withVerification({ ...matrix, malformedGoalChecks: revokedArray() }))).toBeUndefined()
    expect(parseGoalSnapshot(withVerification({ ...matrix, coverageReasons: revokedArray() }))).toBeUndefined()
  })

  test("stripUndefined passes a revoked carrier through instead of throwing", () => {
    const carrier = revokedArray()
    expect(stripUndefined(carrier)).toBe(carrier)
  })
})

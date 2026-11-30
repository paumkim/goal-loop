/**
 * The retired loop knobs vanished from the config surface and the wire read model. The guard must stay
 * permissive about unknown extra fields so a snapshot from an older client still renders, while a plain
 * `/goal` snapshot we emit carries none of them — in particular no explicit `undefined` values, which
 * the host rejects anywhere in an RPC payload.
 */
import { describe, expect, test } from "bun:test"
import { DEFAULTS } from "../../src/core/foundation/config.ts"
import { isGoalSnapshot, stripUndefined } from "../../src/core/coordinator/wire.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

const RETIRED_CONFIG = ["compactOnLoopIteration", "maxLoopSummaryTokens"] as const
const RETIRED_FIELDS = ["loopEnabled", "loopIteration", "loopObjective", "loopMaxLoops", "loopHistory", "loopNotProgress", "loopCompact", "reanchorCount"] as const

const plainGoalSnapshot = (): GoalSnapshot => ({
  version: 1,
  id: "goal_plain",
  sessionID: "ses_plain",
  directory: "/repo",
  condition: "make the checks pass",
  status: "active",
  reason: "not met: checks still red",
  setAt: 1_000,
  startedAt: 1_000,
  turns: 2,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [{ turn: 1, verdict: "not_met", reason: "one test failed", at: 1_100 }],
  elapsedMs: 60_000,
  evaluating: false,
  waiting: false,
  contextSize: 12_000,
  contextLimit: 100_000,
})

describe("retired loop config keys", () => {
  test("DEFAULTS no longer carries the loop-compaction knobs but still carries maxLoops", () => {
    const keys = Object.keys(DEFAULTS)
    expect(keys).toContain("maxLoops")
    expect(DEFAULTS.maxLoops).toBe(5)
    for (const key of RETIRED_CONFIG) {
      expect(keys, `DEFAULTS must not declare ${key}`).not.toContain(key)
      expect(Object.hasOwn(DEFAULTS, key), `DEFAULTS.${key}`).toBe(false)
    }
  })
})

describe("isGoalSnapshot after the loop-field removal", () => {
  test("accepts a plain /goal snapshot and returns it unchanged", () => {
    const snapshot = plainGoalSnapshot()
    expect(isGoalSnapshot(snapshot)).toBe(true)
    expect(snapshot.condition).toBe("make the checks pass")
    expect(snapshot.contextSize).toBe(12_000)
    expect(snapshot.contextLimit).toBe(100_000)
  })

  test("tolerates retired keys on a foreign payload instead of rejecting the whole snapshot", () => {
    const foreign = {
      ...plainGoalSnapshot(),
      loopEnabled: true,
      loopIteration: 2,
      loopObjective: "old objective",
      loopHistory: [{ condition: "old", summary: "done" }],
      compactOnLoopIteration: true,
      maxLoopSummaryTokens: 500,
    }
    expect(isGoalSnapshot(foreign)).toBe(true)
    // Unknown extras are deliberately not validated: a loop flag with a wrong type must not drop a
    // snapshot that is otherwise a valid /goal record either.
    expect(isGoalSnapshot({ ...plainGoalSnapshot(), loopEnabled: "yes" })).toBe(true)
  })

  test("a snapshot built for this client carries none of the retired fields", () => {
    const snapshot: Record<string, unknown> = { ...plainGoalSnapshot() }
    expect(isGoalSnapshot(snapshot)).toBe(true)
    for (const field of RETIRED_FIELDS) expect(Object.keys(snapshot)).not.toContain(field)
    for (const field of RETIRED_CONFIG) expect(Object.keys(snapshot)).not.toContain(field)
  })

  test("stripUndefined drops undefined-valued retired keys so no explicit-undefined key reaches the host", () => {
    const payload: Record<string, unknown> = {
      ...plainGoalSnapshot(),
      loopEnabled: undefined,
      loopHistory: undefined,
      compactOnLoopIteration: undefined,
    }
    const stripped = stripUndefined(payload) as Record<string, unknown>
    expect(stripped.condition).toBe("make the checks pass")
    for (const field of ["loopEnabled", "loopHistory", "compactOnLoopIteration"]) {
      expect(Object.keys(stripped)).not.toContain(field)
    }
  })
})

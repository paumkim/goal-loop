import { describe, expect, test } from "bun:test"
import { goalLifecycle, type GoalRecord } from "../../src/core/foundation/types.ts"

const record = (overrides: Partial<GoalRecord> = {}): GoalRecord => ({
  version: 1,
  id: "goal-1",
  sessionID: "ses_1",
  directory: "/repo",
  condition: "tests pass",
  status: "active",
  setAt: 1,
  startedAt: 1,
  turns: 1,
  stall: 0,
  retries: 0,
  checkins: 0,
  history: [],
  ...overrides,
})

describe("goalLifecycle", () => {
  test("classifies every declared status, with state-specific data", () => {
    expect(goalLifecycle(record())).toEqual({ kind: "active" })
    expect(goalLifecycle(record({ status: "paused", pauseCause: "cap" }))).toEqual({ kind: "paused", cause: "cap" })
    // Legacy paused records have no cause; they are still paused, not inconsistent.
    expect(goalLifecycle(record({ status: "paused" }))).toEqual({ kind: "paused" })
    expect(goalLifecycle(record({ status: "achieved", endedAt: 2 }))).toEqual({ kind: "achieved" })
    expect(goalLifecycle(record({ status: "impossible", endedAt: 2 }))).toEqual({ kind: "impossible" })
    expect(goalLifecycle(record({ status: "cleared", endedAt: 2 }))).toEqual({ kind: "cleared" })
    expect(goalLifecycle(record({ status: "failed", endedAt: 2, failureLabel: "auth" }))).toEqual({ kind: "failed", label: "auth" })
    expect(goalLifecycle(record({ status: "failed", endedAt: 2 }))).toEqual({ kind: "failed" })
  })

  test("active sub-states are distinguished by the fields that carry them", () => {
    const pending = record({ pendingEvaluation: { turn: 3, tools: 2, condition: "tests pass", phase: "continue", at: 9 } })
    expect(goalLifecycle(pending)).toEqual({ kind: "evaluating", phase: "continue", turn: 3 })
    expect(goalLifecycle(record({ waitingSince: 7, waitingSubagents: 2 }))).toEqual({ kind: "waiting", since: 7, subagents: 2 })
    expect(goalLifecycle(record({ waitingSince: 7 }))).toEqual({ kind: "waiting", since: 7, subagents: 0 })
  })

  test("contradictory combinations are named instead of silently resolved", () => {
    const cases: Array<[GoalRecord, string]> = [
      [record({ status: "achieved", endedAt: 2, waitingSince: 3 }), "terminal status carries live evaluation fields"],
      [record({ status: "paused", endedAt: 2 }), "endedAt on a non-terminal goal"],
      [record({ failureLabel: "auth" }), "failureLabel on an active goal"],
      [record({ waitingSubagents: 2 }), "waitingSubagents without waitingSince"],
      [record({ waitingSince: 3, pendingEvaluation: { turn: 1, tools: 0, condition: "x", phase: "evaluate", at: 2 } }), "pendingEvaluation while waiting"],
      [record({ pauseCause: "cap" }), "pauseCause outside a paused goal"],
    ]
    for (const [input, problem] of cases) {
      const lifecycle = goalLifecycle(input)
      expect(lifecycle.kind).toBe("inconsistent")
      if (lifecycle.kind === "inconsistent") {
        expect(lifecycle.declared).toBe(input.status)
        expect(lifecycle.problems).toContain(problem)
      }
    }
  })
})

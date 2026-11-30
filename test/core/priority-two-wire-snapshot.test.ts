import { describe, expect, test } from "bun:test"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"
import { parseGoalSnapshot } from "../../src/core/coordinator/wire.ts"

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
  history: [],
  elapsedMs: 60_000,
  evaluating: false,
  waiting: false,
})

const pendingEvaluation = { turn: 1, tools: 3, condition: "tests pass", phase: "evaluate", at: 1_100 }

describe("goal snapshot additive field validation", () => {
  test("valid waitingSubagents and pendingEvaluation are accepted", () => {
    expect(parseGoalSnapshot({ ...snapshot(), waitingSubagents: 2, pendingEvaluation })?.waitingSubagents).toBe(2)
  })

  test("malformed waitingSubagents is dropped", () => {
    for (const bad of ["2", Number.NaN, Infinity, null, {}]) {
      expect(parseGoalSnapshot({ ...snapshot(), waitingSubagents: bad })).toBeUndefined()
    }
  })

  test("a corrupt pendingEvaluation field is dropped", () => {
    for (const bad of [
      { ...pendingEvaluation, turn: "1" },
      { ...pendingEvaluation, tools: Number.NaN },
      { ...pendingEvaluation, condition: 7 },
      { ...pendingEvaluation, phase: "done" },
      { ...pendingEvaluation, at: "1100" },
      null,
    ]) {
      expect(parseGoalSnapshot({ ...snapshot(), pendingEvaluation: bad })).toBeUndefined()
    }
  })
})

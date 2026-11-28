import { describe, expect, test } from "bun:test"
import { buildLoopIterationLearningEntry } from "../../src/core/learning-log.ts"
import type { GoalRecord, LoopEntry } from "../../src/core/types.ts"

const startedAt = 1_700_000_000_000

const record = (loopHistory: LoopEntry[] = []): GoalRecord => ({
  version: 1,
  id: "goal_test",
  sessionID: "ses_test",
  directory: "/tmp/project",
  condition: "ship it",
  status: "active",
  setAt: startedAt,
  startedAt,
  turns: 9,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [],
  loopEnabled: true,
  loopHistory,
})

const iteration = (version: number, endedAt: number): LoopEntry => ({
  version,
  condition: "ship it",
  summary: `iteration ${version} done`,
  reason: "met",
  turns: 3,
  toolCalls: 7,
  endedAt,
})

describe("loop iteration learning elapsed is per-iteration", () => {
  test("three iterations measure from the previous iteration's end, first from startedAt", () => {
    const ends = [startedAt + 10_000, startedAt + 25_000, startedAt + 45_000]
    const iterations = [1, 2, 3].map((version) => iteration(version, ends[version - 1]!))
    const elapsed = iterations.map((entry, index) =>
      buildLoopIterationLearningEntry(record(iterations.slice(0, index)), entry).elapsedMs,
    )
    expect(elapsed).toEqual([10_000, 15_000, 20_000])
  })
})

import { describe, expect, test } from "bun:test"
import { SID, flush, harness, met, notMet } from "./controller-harness.ts"

describe("context meter snapshot fields", () => {
  test("snapshot attaches a caller-provided context estimate; non-finite or negative estimates are dropped", async () => {
    const h = harness()
    await h.set()
    expect(h.controller.snapshot(SID, undefined, 95_000)?.contextSize).toBe(95_000)
    expect(h.controller.snapshot(SID, undefined, Number.NaN)?.contextSize).toBeUndefined()
    expect(h.controller.snapshot(SID, undefined, -1)?.contextSize).toBeUndefined()
    expect(h.controller.snapshot(SID)?.contextSize).toBeUndefined()
  })

  test("contextSize() returns undefined when the estimateContext dependency is absent (never fabricates a number)", async () => {
    const h = harness()
    await h.set()
    expect(await h.controller.contextSize(SID)).toBeUndefined()
  })

  test("the turn's changed events carry the measured spend and context figures (per-turn refresh)", async () => {
    const h = harness()
    h.setEstimateContext(async () => 432_100)
    await h.set()
    h.changes.length = 0
    h.setUsage({ cost: 7, input: 700, output: 70, reasoning: 0, cacheRead: 5, cacheWrite: 0 })
    h.verdicts.push(notMet("keep going"))
    await h.turn()
    const withFigures = h.changes.filter((c) => c?.contextSize === 432_100)
    expect(withFigures).toHaveLength(4) // the per-turn refresh carries the figure on every changed event
    expect(withFigures[0]?.spend?.cost).toBe(6) // 7 vs the arm-time baseline of 1
  })

  test("the terminal achieved snapshot carries the settled spend AND the last measured context figure", async () => {
    const h = harness()
    h.setEstimateContext(async () => 99_001)
    await h.set()
    h.setUsage({ cost: 8, input: 800, output: 80, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    h.verdicts.push(met("done"))
    await h.turn()
    await flush()
    expect(h.controller.get(SID)?.status).toBe("achieved")
    const terminal = h.changes.at(-1)
    expect(terminal?.spend?.cost).toBe(7)
    expect(terminal?.contextSize).toBe(99_001)
  })
})

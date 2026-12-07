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

  test("a failed arm-time usage read leaves spend unknown until the first successful read seeds the baseline", async () => {
    const env = harness()
    let calls = 0
    let current = { cost: 5, input: 500, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    env.setUsageFn(async () => {
      calls++
      if (calls === 1) throw new Error("usage down")
      return current
    })
    await env.set()
    expect(env.controller.get(SID)?.baseline).toBeUndefined()
    // Unknown, never zero-seeded: the pre-arm cumulative usage is not this goal's spend.
    expect(await env.controller.spend(SID)).toBeUndefined()
    env.changes.length = 0
    current = { cost: 7, input: 700, output: 70, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    env.verdicts.push(notMet("keep going"))
    await env.turn()
    // The first successful read seeds the baseline; that turn's spend since arm stays unknown.
    expect(env.requests[0]?.spend).toBeUndefined()
    expect(env.changes.some((c) => c?.spend !== undefined)).toBe(false)
    expect(env.controller.get(SID)?.baseline?.cost).toBe(7)
    await flush()
    expect((await env.store.load(SID))?.baseline?.cost).toBe(7)
    current = { cost: 10, input: 1000, output: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    env.verdicts.push(notMet("keep going"))
    await env.turn()
    expect(env.requests[1]?.spend?.cost).toBe(3)
    expect((await env.controller.spend(SID))?.cost).toBe(3)
  })

  test("a goal that finishes before the baseline is ever seeded reports no settled spend", async () => {
    const env = harness()
    let calls = 0
    env.setUsageFn(async () => {
      calls++
      if (calls <= 2) throw new Error("usage down") // arm read + evaluation read
      return { cost: 9, input: 900, output: 90, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    })
    await env.set()
    env.verdicts.push(met("done"))
    await env.turn()
    await flush()
    expect(env.controller.get(SID)?.status).toBe("achieved")
    expect(env.changes.at(-1)?.spend).toBeUndefined()
    expect(await env.controller.spend(SID)).toBeUndefined()
  })

  test("restore with a still-failing usage read keeps an unseeded baseline unknown", async () => {
    const env = harness()
    let calls = 0
    env.setUsageFn(async () => {
      calls++
      if (calls === 1) throw new Error("usage down")
      return { cost: 5, input: 500, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    })
    await env.set()
    await flush()
    const restored = harness({}, env.storage)
    restored.setUsageFn(async () => {
      throw new Error("usage down")
    })
    await restored.controller.restore({ resume: false })
    expect(restored.controller.get(SID)?.baseline).toBeUndefined()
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

import { describe, expect, test } from "bun:test"
import { CONTEXT_BAR_CELLS, contextMeter, lastVerdict, relativeTime, trailWindow, turnsSinceVerdict, verdictCounts, verdictEntryGlyph, verdictGlyph, verdictStreak } from "../../src/core/telemetry/history.ts"
import type { VerdictEntry } from "../../src/core/foundation/types.ts"
import { nonNegative } from "../../src/core/ui/format.ts"

describe("nonNegative", () => {
  test("matches the former inline clamp for finite, negative, non-finite and boundary inputs", () => {
    const oracle = (n: number) => (Number.isFinite(n) ? Math.max(0, n) : 0)
    const cases = [0, -0, 1, -1, 0.5, -0.5, Number.MAX_VALUE, Number.MIN_VALUE, NaN, Infinity, -Infinity]
    for (const n of cases) expect(nonNegative(n)).toBe(oracle(n))
  })
})

const verdict = (turn: number, verdict: VerdictEntry["verdict"]): VerdictEntry => ({ turn, verdict, reason: "", at: turn * 1000 })

describe("verdictGlyph", () => {
  test("maps each verdict", () => {
    expect(verdictGlyph("met")).toBe("✓")
    expect(verdictGlyph("not_met")).toBe("✗")
    expect(verdictGlyph("impossible")).toBe("⊘")
  })

  test("ascii arm demotes to the sparkline ramp family under NO_COLOR / TERM=dumb", () => {
    expect(verdictGlyph("met", true)).toBe("+")
    expect(verdictGlyph("not_met", true)).toBe("x")
    expect(verdictGlyph("impossible", true)).toBe("!")
  })
})

describe("trailWindow", () => {
  const history = Array.from({ length: 30 }, (_, index) => verdict(index + 1, index % 3 === 0 ? "met" : "not_met"))

  test("keeps the newest `limit` entries, oldest first", () => {
    const { shown, total } = trailWindow(history, 24)
    expect(total).toBe(30)
    expect(shown).toHaveLength(24)
    expect(shown[0]?.turn).toBe(7)
    expect(shown[shown.length - 1]?.turn).toBe(30)
  })

  test("returns everything when the limit covers the history", () => {
    const { shown, total } = trailWindow(history, 40)
    expect(total).toBe(30)
    expect(shown).toHaveLength(30)
  })

  test("empty history yields an empty window", () => {
    expect(trailWindow([], 24)).toEqual({ shown: [], total: 0 })
  })
})

describe("verdictCounts", () => {
  test("tallies each verdict kind and the total", () => {
    const counts = verdictCounts([verdict(1, "not_met"), verdict(2, "met"), verdict(3, "not_met"), verdict(4, "impossible")])
    expect(counts).toEqual({ met: 1, not_met: 2, impossible: 1, total: 4 })
  })

  test("empty history yields all zeros", () => {
    expect(verdictCounts([])).toEqual({ met: 0, not_met: 0, impossible: 0, total: 0 })
  })
})

describe("lastVerdict", () => {
  test("returns the newest entry (history is oldest first)", () => {
    expect(lastVerdict([verdict(1, "not_met"), verdict(2, "met")])?.turn).toBe(2)
  })

  test("returns undefined for an empty history", () => {
    expect(lastVerdict([])).toBeUndefined()
  })
})

describe("verdictStreak", () => {
  test("counts the trailing run of identical verdicts", () => {
    const history = [verdict(1, "met"), verdict(2, "not_met"), verdict(3, "not_met"), verdict(4, "not_met")]
    expect(verdictStreak(history)).toEqual({ verdict: "not_met", count: 3 })
  })

  test("a single trailing verdict has count 1", () => {
    expect(verdictStreak([verdict(1, "met")])).toEqual({ verdict: "met", count: 1 })
  })

  test("empty history yields verdict undefined and count 0", () => {
    expect(verdictStreak([])).toEqual({ verdict: undefined, count: 0 })
  })
})

describe("relativeTime", () => {
  const now = 100_000_000_000

  test("under a minute reads just now", () => {
    expect(relativeTime(now - 30_000, now)).toBe("just now")
  })

  test("minutes under an hour", () => {
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m ago")
  })

  test("hours and remaining minutes under a day", () => {
    expect(relativeTime(now - (3 * 60 + 20) * 60_000, now)).toBe("3h 20m ago")
  })

  test("days and remaining hours beyond a day", () => {
    expect(relativeTime(now - (2 * 24 * 60 + 3 * 60) * 60_000, now)).toBe("2d 3h ago")
  })

  test("future timestamps clamp to just now", () => {
    expect(relativeTime(now + 60_000, now)).toBe("just now")
  })

  test("non-finite input yields just now", () => {
    expect(relativeTime(Number.NaN, now)).toBe("just now")
  })
})

describe("turnsSinceVerdict", () => {
  test("difference clamped to >= 0", () => {
    expect(turnsSinceVerdict(4, 3)).toBe(1)
    expect(turnsSinceVerdict(3, 3)).toBe(0)
    expect(turnsSinceVerdict(2, 3)).toBe(0)
  })

  test("non-finite input yields 0", () => {
    expect(turnsSinceVerdict(Number.NaN, 3)).toBe(0)
    expect(turnsSinceVerdict(4, Number.NaN)).toBe(0)
  })
})

describe("contextMeter", () => {
  test("renders a proportionate fill against the threshold", () => {
    const meter = contextMeter(75_000, 150_000)
    expect(meter.filled).toBe(8)
    expect(meter.pct).toBe(50)
    expect(meter.hot).toBe(false)
    expect(meter.over).toBe(false)
    expect(meter.text).toBe("█".repeat(8) + "░".repeat(CONTEXT_BAR_CELLS - 8))
  })

  test("clamps to a full bar past the threshold; pct stays honest above 100", () => {
    const meter = contextMeter(180_000, 150_000)
    expect(meter.filled).toBe(CONTEXT_BAR_CELLS)
    expect(meter.pct).toBe(120)
    expect(meter.hot).toBe(true)
    expect(meter.over).toBe(true)
  })

  test("the hot band begins at 80% of the threshold", () => {
    expect(contextMeter(119_000, 150_000).hot).toBe(false)
    expect(contextMeter(120_000, 150_000).hot).toBe(true)
  })

  test("zero or disabled capacity yields no bar and no pct", () => {
    for (const capacity of [undefined, 0, -1, Number.NaN]) {
      const meter = contextMeter(95_000, capacity)
      expect(meter.filled).toBe(0)
      expect(meter.pct).toBeUndefined()
      expect(meter.hot).toBe(false)
      expect(meter.text).toBe("░".repeat(CONTEXT_BAR_CELLS))
    }
  })

  test("non-finite size degrades to an empty bar, never NaN", () => {
    const meter = contextMeter(Number.NaN, 150_000)
    expect(meter.filled).toBe(0)
    expect(meter.pct).toBe(0)
    expect(meter.hot).toBe(false)
  })
})

describe("ASCII demotion (NO_COLOR / TERM=dumb)", () => {
  test("contextMeter paints the same shape in ink-density ASCII under ascii=true", () => {
    const meter = contextMeter(50_000, 100_000, 10, true)
    expect(meter.text).toBe("#####-----")
    expect(meter.pct).toBe(50)
    expect(contextMeter(0, undefined, 10, true).text).toBe("----------")
  })
})

describe("verdictEntryGlyph", () => {
  test("a met verdict from a zero-tool turn paints the satisfied-at-HEAD hollow glyph", () => {
    expect(verdictEntryGlyph({ verdict: "met", toolCalls: 0 })).toBe("○")
    expect(verdictEntryGlyph({ verdict: "met", toolCalls: 0 }, true)).toBe(".")
  })

  test("a met verdict from a worked turn keeps the check glyph", () => {
    expect(verdictEntryGlyph({ verdict: "met", toolCalls: 3 })).toBe("✓")
    expect(verdictEntryGlyph({ verdict: "met", toolCalls: 3 }, true)).toBe("+")
  })

  test("an entry from before toolCalls existed paints the verdict glyph", () => {
    expect(verdictEntryGlyph({ verdict: "met" })).toBe("✓")
    expect(verdictEntryGlyph({ verdict: "met" }, true)).toBe("+")
  })

  test("not_met and impossible keep the verdict glyph even at zero tools", () => {
    expect(verdictEntryGlyph({ verdict: "not_met", toolCalls: 0 })).toBe("✗")
    expect(verdictEntryGlyph({ verdict: "impossible", toolCalls: 0 })).toBe("⊘")
  })
})


/**
 * The verdict-trail retention cap, unit level: the bounding helper itself and the cap-aware count
 * the displays use. The dossier, HUD remediation and sealed-dossier attestation surfaces that read
 * the trimmed trail were retired with the goal machinery (src/core/evidence/dossier*.ts, the HUD
 * helpers in src/core/ui/hud.ts), so only the pure foundation helpers are pinned here. The
 * controller-level behavior is exercised end to end in test/loop.test.ts.
 */
import { describe, expect, test } from "bun:test"
import type { Verdict, VerdictEntry } from "../../src/core/foundation/types.ts"
import { boundVerdictHistory, totalVerdictCount, MAX_VERDICT_HISTORY_ENTRIES } from "../../src/core/foundation/types.ts"

const verdict = (turn: number, kind: Verdict = "not_met"): VerdictEntry => ({
  turn,
  verdict: kind,
  reason: `turn ${turn} reason`,
  at: 1_700_000_000_000 + turn * 1000,
  toolCalls: 2,
  sha: "b".repeat(40),
})
const verdicts = (from: number, to: number, kind: Verdict = "not_met"): VerdictEntry[] =>
  Array.from({ length: to - from + 1 }, (_, i) => verdict(from + i, kind))

describe("boundVerdictHistory", () => {
  test("keeps everything at or below the cap and reports zero drops", () => {
    expect(boundVerdictHistory([])).toEqual({ retained: [], dropped: 0 })
    const atCap = verdicts(1, MAX_VERDICT_HISTORY_ENTRIES)
    const bound = boundVerdictHistory(atCap)
    expect(bound.dropped).toBe(0)
    expect(bound.retained.map((e) => e.turn)).toEqual(atCap.map((e) => e.turn))
  })

  test("drops the oldest entries beyond the cap and keeps the newest", () => {
    const all = verdicts(1, MAX_VERDICT_HISTORY_ENTRIES + 7)
    const bound = boundVerdictHistory(all)
    expect(bound.dropped).toBe(7)
    expect(bound.retained).toHaveLength(MAX_VERDICT_HISTORY_ENTRIES)
    expect(bound.retained[0]!.turn).toBe(8)
    expect(bound.retained.at(-1)!.turn).toBe(MAX_VERDICT_HISTORY_ENTRIES + 7)
  })
})

describe("totalVerdictCount", () => {
  test("is retained length when nothing was dropped (and 0 for empty/absent)", () => {
    expect(totalVerdictCount({})).toBe(0)
    expect(totalVerdictCount({ history: verdicts(1, 4) })).toBe(4)
  })

  test("adds the dropped count to the retained length", () => {
    expect(totalVerdictCount({ history: verdicts(6, 10), historyDropped: 5 })).toBe(10)
  })
})

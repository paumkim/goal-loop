/**
 * The fresh-goal evaluator teaching hint: the one HudCard row planner that still has a live home.
 * The HUD card itself was retired with the goal machinery, so the card-row, viewport-ceiling,
 * width and breathing-room suites went with it; the pure `evaluatorHint` helper that survives in
 * src/core/ui/hud.ts keeps its behavior pinned here.
 */
import { now, hudGoal as plainGoal } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { evaluatorHint, EVALUATOR_HINT_CARD, EVALUATOR_HINT_FULL } from "../../src/core/ui/hud.ts"

describe("evaluatorHint", () => {
  const fresh = () => plainGoal({ turns: 0, history: [], reason: undefined, spend: undefined })

  test("a freshly armed goal teaches", () => {
    const hint = evaluatorHint(fresh())
    expect(hint).not.toBeNull()
    expect(hint?.card).toBe(EVALUATOR_HINT_CARD)
    expect(hint?.full).toBe(EVALUATOR_HINT_FULL)
    // The card cell must fit the 56-cell card interior (64-wide panel minus label and gap).
    expect(hint?.card.length).toBeLessThanOrEqual(56)
  })

  test("gone forever after the first turn, the first verdict, or a pause — and when remediation owns the moment", () => {
    expect(evaluatorHint(plainGoal({ turns: 0, history: [], retries: 4 }))).toBeNull()
    expect(evaluatorHint(plainGoal({ turns: 1, history: [] }))).toBeNull()
    expect(evaluatorHint(plainGoal({ turns: 0, history: [{ turn: 1, verdict: "not_met", reason: "no", at: now }] }))).toBeNull()
    expect(evaluatorHint(plainGoal({ turns: 0, history: [], status: "paused", pauseCause: "cap" }))).toBeNull()
    expect(evaluatorHint(plainGoal({ turns: 0, history: [], status: "achieved" }))).toBeNull()
    expect(evaluatorHint(plainGoal({ turns: 0, history: [], status: "failed" }))).toBeNull()
  })
})

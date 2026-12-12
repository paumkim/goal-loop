/**
 * Card row planning: hints, spend/context/why rows, viewport ceilings, width and breathing room.
 */
import { hudTheme as theme, now, hudGoal as plainGoal } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { HudCard, hudCardRows, cardRowPlan, CARD_VERTICAL_PADDING, cardWidth } from "../../src/hud-card.tsx"
import { evaluatorHint, EVALUATOR_HINT_CARD, EVALUATOR_HINT_FULL } from "../../src/core/ui/hud.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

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

  test("hudCardRows grows one row for the teaching hint while the goal is fresh", () => {
    expect(hudCardRows(fresh())).toBe(7)
    // After the first turn lands, the hint is gone and the card relaxes to its pre-hint size.
    expect(hudCardRows(plainGoal({ turns: 1, history: [{ turn: 1, verdict: "not_met", reason: "no", at: now }] }))).toBe(8)
  })
})

describe("hudCardRows", () => {
  test("grows by exactly one row when the snapshot carries a spend estimate", () => {
    const spend = { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 }
    expect(hudCardRows(plainGoal({ spend }))).toBe(9)
    const { history: _h, spend: _s, ...bare } = plainGoal({ spend })
    expect(hudCardRows(bare as unknown as GoalSnapshot)).toBe(7)
  })

  test("grows by one row for the last-verdict line and one for the remediation", () => {
    expect(hudCardRows(plainGoal())).toBe(8)
    expect(hudCardRows(plainGoal({ retries: 4 }))).toBe(10)
    expect(hudCardRows(plainGoal({ status: "paused", pauseCause: "cap" }))).toBe(10)
    const { history: _h, ...noHistory } = plainGoal()
    expect(hudCardRows(noHistory as GoalSnapshot)).toBe(7)
  })
})

describe("hudCardRows viewport ceiling (maxRows) — optional rows drop until the core fits", () => {
  // hint-only goal: freshly armed, one spend estimate, no verdicts, no remediation (evaluatorHint yields to remediation)
  const hinted = () =>
    plainGoal({ turns: 0, history: [], spend: { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 } })
  // remediation-only goal: a stuck retry (hint yields to remediation by rule), no spend, no verdicts
  const hot = () =>
    plainGoal({ turns: 0, history: [], retries: 4 })

  test("a one-line remediation costs one row, not the flat two it reserved before", () => {
    // 'goal failed — /goal clear to reset' is 34 cells — one row at the 49-cell remediation width
    const failed = plainGoal({ status: "failed", history: undefined as unknown as GoalSnapshot["history"] })
    expect(hudCardRows(failed)).toBe(8)
  })

  test("a long failureLabel costs the rows it actually wraps to, not a flat two", () => {
    const failed = plainGoal({ status: "failed", failureLabel: "x".repeat(100), history: undefined as unknown as GoalSnapshot["history"] })
    expect(hudCardRows(failed)).toBe(10) // 6 core (2 padding + 4) + why 1 + 3 wrapped remediation rows
  })

  test("under a ceiling the teaching hint drops first, then spend", () => {
    const goal = hinted()
    // full: 6 core (2 padding + 4) + spend 1 + hint 1 + why 1 = 9
    expect(hudCardRows(goal)).toBe(9)
    expect(hudCardRows(goal, false, 8)).toBe(8) // hint gone, spend and why kept
    expect(hudCardRows(goal, false, 7)).toBe(7) // hint and spend gone, why kept
    expect(hudCardRows(goal, false, 6)).toBe(6) // hint, spend and why gone: the core (with its breathing room) remains
    expect(hudCardRows(goal, false, 5)).toBe(6)
  })

  test("under a ceiling the remediation drops only after hint, spend and last", () => {
    const goal = hot() // 6 core + why 1 + remediation 2 = 9 (the retry remedy wraps to two rows at 49 cells)
    expect(hudCardRows(goal)).toBe(9)
    expect(hudCardRows(goal, false, 8)).toBe(8) // why gone, remediation kept
    expect(hudCardRows(goal, false, 6)).toBe(6) // remediation gone: the irreducible core remains
  })

  test("the last-verdict row drops after spend; the menu never drops", () => {
    const paused = plainGoal({ status: "paused", pauseCause: "cap", spend: { cost: 1, input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 } })
    // 6 core + spend 1 + why 1 + last 1 + remediation('turn cap…' 79 cells → 2 rows) = 11
    expect(hudCardRows(paused)).toBe(11)
    expect(hudCardRows(paused, false, 9)).toBe(9) // spend and why gone
    expect(hudCardRows(paused, false, 6)).toBe(6) // spend, why, last and remediation gone: the irreducible core
    expect(hudCardRows(paused, true, 2)).toBe(11) // menu rows never drop; remediation gone: 6 core + menu 5
  })

  test("cardRowPlan and hudCardRows agree — the painted rows are the anchored rows", () => {
    expect(cardRowPlan(hinted())).toEqual({ rows: 9, hint: true, spend: true, context: false, why: true, last: false, remediation: false })
    expect(cardRowPlan(hinted(), false, 8)).toEqual({ rows: 8, hint: false, spend: true, context: false, why: true, last: false, remediation: false })
    expect(cardRowPlan(hinted(), false, 7)).toEqual({ rows: 7, hint: false, spend: false, context: false, why: true, last: false, remediation: false })
    expect(cardRowPlan(hinted(), false, 6)).toEqual({ rows: 6, hint: false, spend: false, context: false, why: false, last: false, remediation: false })
    expect(cardRowPlan(hot(), false, 8)).toEqual({ rows: 8, hint: false, spend: false, context: false, why: false, last: false, remediation: true })
    expect(cardRowPlan(hot(), false, 6)).toEqual({ rows: 6, hint: false, spend: false, context: false, why: false, last: false, remediation: false })
    expect(cardRowPlan(hot())).toEqual({ rows: 9, hint: false, spend: false, context: false, why: true, last: false, remediation: true })
  })
})

describe("hudCardRows context meter row", () => {
  const metered = () =>
    plainGoal({ turns: 0, history: [], spend: { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 }, contextSize: 95_000 })

  test("grows by exactly one row when the snapshot carries a context estimate", () => {
    // hinted() shape (6 core + spend 1 + hint 1 + why 1 = 9) plus the context row = 10; without spend = 9
    expect(hudCardRows(metered())).toBe(10)
    const { spend: _s, ...noSpend } = metered()
    expect(hudCardRows(noSpend as GoalSnapshot)).toBe(9) // hint 1 + context 1 + why 1 + 6 core
    const { contextSize: _c, ...noContext } = metered()
    expect(hudCardRows(noContext as GoalSnapshot)).toBe(9) // unchanged from the pre-context plan
  })

  test("under a ceiling the context row drops after spend and before the last-verdict row", () => {
    const goal = metered()
    expect(hudCardRows(goal, false, 8)).toBe(8) // hint and spend gone; context and why kept
    expect(hudCardRows(goal, false, 7)).toBe(7) // hint, spend and context gone; why kept
    expect(hudCardRows(goal, false, 6)).toBe(6) // hint, spend, context and why gone: the irreducible core
    // a verdicts-bearing goal: why drops after context, before the last-verdict row
    const withLast = plainGoal({ contextSize: 95_000, spend: undefined })
    expect(hudCardRows(withLast)).toBe(9) // 6 core + context 1 + why 1 + last 1
    expect(hudCardRows(withLast, false, 7)).toBe(7) // context and why gone, last kept
    expect(cardRowPlan(withLast, false, 7)).toEqual({ rows: 7, hint: false, spend: false, context: false, why: false, last: true, remediation: false })
  })
})

describe("hudCardRows why row", () => {
  test("grows by exactly one row when the snapshot carries an evaluator reason", () => {
    expect(hudCardRows(plainGoal())).toBe(8) // 6 core + why 1 + last 1
    const { reason: _r, ...noReason } = plainGoal()
    expect(hudCardRows(noReason as GoalSnapshot)).toBe(7) // last kept
    expect(hudCardRows(plainGoal({ reason: "   " }))).toBe(7) // whitespace-only reason paints no row
  })

  test("under a ceiling the why row drops after context and before the last-verdict row", () => {
    const goal = plainGoal({ contextSize: 95_000, spend: undefined })
    // full: 6 core + context 1 + why 1 + last 1 = 9
    expect(hudCardRows(goal)).toBe(9)
    expect(hudCardRows(goal, false, 8)).toBe(8) // context gone, why and last kept
    expect(hudCardRows(goal, false, 7)).toBe(7) // why gone too, last kept
    expect(cardRowPlan(goal, false, 7)).toEqual({ rows: 7, hint: false, spend: false, context: false, why: false, last: true, remediation: false })
  })
})

describe("hudCardRows with the context menu", () => {
  test("the menu adds exactly five rows to the absolute-mount anchor; the default stays unchanged", () => {
    const base = hudCardRows(plainGoal())
    expect(hudCardRows(plainGoal(), true)).toBe(base + 5)
    expect(hudCardRows(plainGoal(), false)).toBe(base)
    expect(hudCardRows(plainGoal())).toBe(base)
  })
})

describe("cardWidth — the fluid card", () => {
  test("the 64-cell design holds exactly at the 80-column floor; wider terminals expand to the ceiling, narrower compress to the floor", () => {
    expect(cardWidth(80)).toBe(64)   // the 80-column floor contract: 80 − 16 = 64
    expect(cardWidth(100)).toBe(84)
    expect(cardWidth(112)).toBe(88)  // ceiling reached at 104
    expect(cardWidth(200)).toBe(88)
    expect(cardWidth(60)).toBe(52)   // floor reached at 68
    expect(cardWidth(40)).toBe(52)
    expect(cardWidth(Number.NaN)).toBe(64)   // non-finite input yields the conservative design, never a guess
    expect(cardWidth(Number.POSITIVE_INFINITY)).toBe(88)
  })

  test("hudCardRows threads the measured width — a long remediation wraps into fewer rows on a wide card than on a narrow one", () => {
    const hot = plainGoal({ retries: 4, failureLabel: "x".repeat(100) })
    const narrow = hudCardRows(hot, false, Number.POSITIVE_INFINITY, 52)
    const wide = hudCardRows(hot, false, Number.POSITIVE_INFINITY, 88)
    expect(narrow).toBeGreaterThan(wide)
  })

  test("on a 120-column terminal the condition row shows past the default condition budget", async () => {
    const marker = "x".repeat(60)
    const condition = marker + "y".repeat(20)
    const wide = await testRender(() => <HudCard goal={plainGoal({ condition })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />, { width: 120, height: 24 })
    await wide.renderOnce()
    const wideFrame = wide.captureCharFrame()
    expect(wideFrame).toContain(marker)          // 88-cell card → 63-cell budget: all 60 x's fit
    await wide.renderer.destroy()
    const fixed = await testRender(() => <HudCard goal={plainGoal({ condition })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} width={64} />, { width: 120, height: 24 })
    await fixed.renderOnce()
    const fixedFrame = fixed.captureCharFrame()
    expect(fixedFrame).toContain("x".repeat(38) + "…")   // explicit override keeps the 64-cell budget: truncates (25-cell furniture incl. the always-mounted affordance cell)
    await fixed.renderer.destroy()
  })

  test("at the 52-cell card floor the condition budget is width−25", async () => {
    const marker = "x".repeat(40)
    const narrow = await testRender(() => <HudCard goal={plainGoal({ condition: marker })} theme={theme} elapsedMs={() => 1000} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} width={52} />, { width: 120, height: 24 })
    await narrow.renderOnce()
    expect(narrow.captureCharFrame()).toContain("x".repeat(26) + "…")   // 52 − 25 = 27 cells
    await narrow.renderer.destroy()
  })
})

describe("card breathing room — the core plan reserves the padding rows", () => {
  test("CARD_VERTICAL_PADDING is two rows and every plan pays for it", () => {
    expect(CARD_VERTICAL_PADDING).toBe(2)
    // the irreducible core (title + condition + now + actions) is four rows; the padding lifts it to six.
    const { history: _h, reason: _r, spend: _s, contextSize: _c, ...bare } = plainGoal()
    expect(cardRowPlan(bare as unknown as GoalSnapshot).rows).toBe(6)
  })
})

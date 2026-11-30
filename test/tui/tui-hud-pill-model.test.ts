/**
 * Pill model, ambient breath, pin suffix/budget, motion gating and terminal acknowledgment.
 */
import { verdicts, hudGoal as plainGoal } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { pinBudget } from "../../src/hud-card.tsx"
import { pillModel, currentTurnCount, breathGlyph, breathCrest, BREATH_PERIOD_MS, BREATH_PHASE_MS, BREATH_REST, pinSuffix, motionDisabled, terminalPill, TERMINAL_ACK_MS, ACK_FLASH_MS, pillMotionNeeded } from "../../src/core/ui/hud.ts"
import type { GoalSnapshot, Verdict } from "../../src/core/foundation/types.ts"
import stringWidth from "string-width"

describe("pillModel", () => {
  test("an armed goal renders its state, elapsed and evaluated count with the armed tone", () => {
    const pill = pillModel(plainGoal(), 1000 * 60 * 12)
    expect(pill.text).toContain("goal active")
    expect(pill.text).toContain("12m")
    // The label counts completed evaluations on the verdict trail, not the turn currently being run.
    expect(pill.text).toContain("4 turns evaluated")
    expect(pill.tone).toBe("armed")
  })

  test("the pill counts completed evaluations from the verdict trail, not the re-dispatch counter", () => {
    // A fresh arm has nothing evaluated yet; there is no count to paint.
    const fresh = plainGoal({ turns: 0, history: [] })
    expect(currentTurnCount(fresh)).toBe(0)
    expect(pillModel(fresh, 0).text).not.toContain("turn")

    // Each landed verdict is one evaluated turn. `turns` may be one ahead while the next turn runs,
    // but the trail is authoritative and moves exactly when a verdict lands.
    const afterFirst = plainGoal({ turns: 1, history: verdicts(["not_met"]) })
    expect(currentTurnCount(afterFirst)).toBe(1)
    expect(pillModel(afterFirst, 0).text).toContain("1 turn evaluated")

    const afterSecond = plainGoal({ turns: 2, history: verdicts(["not_met", "not_met"]) })
    expect(currentTurnCount(afterSecond)).toBe(2)
    expect(pillModel(afterSecond, 0).text).toContain("2 turns evaluated")
  })

  test("a long verdict trail wins over a stale one-turn counter", () => {
    // Regression for the live pill reading "1 turn" while the detail card read "14x not_met in a row".
    // A snapshot with a long trail and a stale `turns` counter still reports all 14 evaluations.
    const fourteen = verdicts(Array.from({ length: 14 }, (): Verdict => "not_met"))
    const stuck = plainGoal({ turns: 0, history: fourteen })
    expect(currentTurnCount(stuck)).toBe(14)
    const text = pillModel(stuck, 1000 * 60 * 4 * 43).text
    expect(text).toContain("14 turns evaluated")
    expect(text).not.toMatch(/ · 1 turn\b/)
  })

  test("a non-finite legacy turns counter falls back to the verdict trail, never NaN", () => {
    for (const turns of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(currentTurnCount(plainGoal({ turns, history: verdicts(["not_met", "not_met"]) }))).toBe(2)
      expect(currentTurnCount(plainGoal({ turns, history: [] }))).toBe(0)
    }
  })

  test("the evaluated count stays stable across an in-flight turn, pause, and terminal settle", () => {
    // A turn in flight is not evaluated yet: one landed verdict stays one.
    const inFlight = plainGoal({ turns: 1, history: verdicts(["not_met"]), evaluating: true })
    expect(currentTurnCount(inFlight)).toBe(1)
    expect(pillModel(inFlight, 0).text).toContain("1 turn evaluated")

    // Paused and terminal goals read the same trail — no backwards jump when the goal settles.
    const paused = plainGoal({ turns: 2, history: verdicts(["not_met", "not_met"]), status: "paused" })
    expect(currentTurnCount(paused)).toBe(2)
    expect(pillModel(paused, 0).text).toContain("2 turns evaluated")

    const done = plainGoal({ turns: 2, history: verdicts(["not_met", "met"]), status: "achieved" })
    expect(currentTurnCount(done)).toBe(2)
    expect(terminalPill(done, 0)!.text).toContain("2 turns")
  })

  test("an armed goal whose kickoff is in flight paints 'queued', not 'active'", () => {
    const pill = pillModel(plainGoal({ queued: true }), 1000 * 60 * 12)
    expect(pill.text).toContain("queued")
    expect(pill.text).not.toContain("active")
    expect(pill.tone).toBe("armed")
  })

  test("a budget drops retry first, then the evaluated count, then truncates the core", () => {
    const distress = plainGoal({ turns: 123, retries: 12 })
    const full = pillModel(distress, 1000 * 60 * 45)
    expect(stringWidth(full.text)).toBeLessThanOrEqual(Number.POSITIVE_INFINITY)
    // A tight budget drops retry first; the evaluated count survives.
    const dropRetry = pillModel(distress, 1000 * 60 * 45, false, 45)
    expect(dropRetry.text).not.toContain("retry")
    expect(dropRetry.text).toContain("turns evaluated")
    expect(stringWidth(dropRetry.text)).toBeLessThanOrEqual(45)
    // 25 cells: retry and the evaluated count are both gone; the state core remains.
    const dropTurns = pillModel(distress, 1000 * 60 * 45, false, 25)
    expect(dropTurns.text).not.toContain("turns")
    expect(dropTurns.text).not.toContain("retry")
    expect(stringWidth(dropTurns.text)).toBeLessThanOrEqual(25)
    // An absurdly small budget hard-truncates the core with an ellipsis instead of painting wide.
    const tiny = pillModel(distress, 1000 * 60 * 45, false, 8)
    expect(stringWidth(tiny.text)).toBeLessThanOrEqual(8)
    expect(tiny.text.endsWith("…")).toBe(true)
  })

  test("ascii mode demotes the state glyph and leaves the rest of the label untouched", () => {
    const pill = pillModel(plainGoal(), 1000 * 60 * 12, true)
    expect(pill.text.startsWith("* goal active")).toBe(true)
    expect(pill.text).not.toContain("●")
    expect(pill.text).not.toContain("○")
    expect(pill.tone).toBe("armed")
  })

  test("evaluating goal renders the checking state and evaluating tone", () => {
    const pill = pillModel(plainGoal({ evaluating: true }), 1000 * 60 * 12)
    expect(pill.text).toContain("checking")
    expect(pill.tone).toBe("evaluating")
  })

  test("paused goal renders the paused tone", () => {
    expect(pillModel(plainGoal({ status: "paused" }), 0).tone).toBe("paused")
  })

  test("a goal stuck at 3 failed turns renders the stuck word with the retry counter and the retrying tone", () => {
    const pill = pillModel(plainGoal({ retries: 3 }), 1000 * 60 * 12)
    expect(pill.text).toContain("stuck")
    expect(pill.text).toContain("· retry 3")
    expect(pill.tone).toBe("retrying")
  })

  test("two retries are not stuck yet", () => {
    const pill = pillModel(plainGoal({ retries: 2 }), 1000 * 60 * 12)
    expect(pill.text).not.toContain("retry")
    expect(pill.tone).toBe("armed")
  })

  test("paused outranks a stuck retry (the pause IS the rate-limit story)", () => {
    const pill = pillModel(plainGoal({ retries: 5, status: "paused" }), 1000 * 60 * 12)
    expect(pill.tone).toBe("paused")
    expect(pill.text).toContain("· retry 5")
  })
})

describe("the breath — the ambient dot (workstream XII)", () => {
  const working = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot =>
    plainGoal({ turns: 3, ...overrides })

  test("four 600ms phases make a 2.4s period — about a quarter-minute per cycle, never a heartbeat", () => {
    expect(BREATH_PERIOD_MS).toBe(2_400)
    expect(BREATH_PHASE_MS).toBe(600)
    expect(BREATH_PERIOD_MS / BREATH_PHASE_MS).toBe(4)
  })

  test("the wave swells and eases back symmetrically — ◦ ○ ◎ ○", () => {
    expect([0, 1, 2, 3].map((p) => breathGlyph(p))).toEqual(["\u25E6", "\u25CB", "\u25CE", "\u25CB"])
    expect(breathGlyph(4)).toBe(breathGlyph(0))
    expect(breathGlyph(-1)).toBe(breathGlyph(3))
  })

  test("an undefined or non-finite phase paints the static resting face — the reduced-motion contract", () => {
    expect(breathGlyph(undefined)).toBe(BREATH_REST)
    expect(BREATH_REST).toBe("\u25CB")
    expect(breathGlyph(Number.NaN)).toBe(BREATH_REST)
  })

  test("only the crest phase carries the bold — every other phase renders at normal weight", () => {
    expect([0, 1, 2, 3].map((p) => breathCrest(p))).toEqual([false, false, true, false])
    expect(breathCrest(undefined)).toBe(false)
    expect(breathCrest(Number.NaN)).toBe(false)
  })

  test("the dot is one cell at every phase, in both arms — the pill budget math is phase-independent", () => {
    for (const phase of [0, 1, 2, 3, undefined] as const) {
      expect(stringWidth(breathGlyph(phase))).toBe(1)
      expect(stringWidth(breathGlyph(phase, true))).toBe(1)
    }
    expect(breathGlyph(undefined, true)).toBe("*")
    expect(breathGlyph(2, true)).toBe("*")
  })

  test("every breath frame of a working pill differs only in the leading dot — the one-cell contract", () => {
    const frames = [0, 1, 2, 3].map((p) => pillModel(working(), 1000 * 60 * 41, false, Number.POSITIVE_INFINITY, p).text)
    const rest = [...frames[0]!].slice(1).join("")
    for (const frame of frames.slice(1)) expect([...frame].slice(1).join("")).toBe(rest)
    expect(new Set(frames.map((f) => [...f][0])).size).toBeGreaterThan(1)
  })

  test("the resting (reduced-motion) frame is itself legible — a working pill at rest reads goal active", () => {
    const text = pillModel(working(), 1000 * 60 * 41).text
    expect(text).toBe("\u25CB goal active · 41m · 3 turns evaluated")
  })

  test("waiting, paused and stuck paint static, distinct glyphs — never the wave, in any phase", () => {
    for (const phase of [0, 1, 2, 3] as const) {
      expect(pillModel(working({ waiting: true }), 0, false, Number.POSITIVE_INFINITY, phase).text.startsWith("\u25EF")).toBe(true) // ◯ — large empty ring, distinct from the wave
      expect(pillModel(working({ status: "paused" }), 0, false, Number.POSITIVE_INFINITY, phase).text.startsWith("\u2016")).toBe(true) // ‖
      expect(pillModel(working({ retries: 3 }), 0, false, Number.POSITIVE_INFINITY, phase).text.startsWith("\u25CF")).toBe(true) // ● — nothing executes, so no breath
    }
    // ASCII arm: o / | / *
    expect(pillModel(working({ waiting: true }), 0, true).text.startsWith("o")).toBe(true)
    expect(pillModel(working({ status: "paused" }), 0, true).text.startsWith("|")).toBe(true)
    expect(pillModel(working({ retries: 3 }), 0, true).text.startsWith("*")).toBe(true)
  })

  test("the waiting hollow ring (◯) is distinct from every breath face and the resting face", () => {
    for (const phase of [0, 1, 2, 3] as const) {
      const waiting = pillModel(working({ waiting: true }), 0, false, Number.POSITIVE_INFINITY, phase)
      expect(waiting.text.startsWith("\u25EF")).toBe(true)
      expect(waiting.text.startsWith(breathGlyph(phase))).toBe(false)
    }
    expect(breathGlyph(undefined)).not.toBe("\u25EF")
  })

  test("an evaluating goal paints the full wave at rest — the crest face is ◎, and weight is the caller's lever", () => {
    const text = pillModel(working({ evaluating: true }), 1000 * 60 * 41, false, Number.POSITIVE_INFINITY, 2).text
    expect(text.startsWith("\u25CE goal checking · 41m · 3 turns evaluated")).toBe(true)
  })
})

describe("pinSuffix", () => {
  test("returns empty when the condition budget is below PIN_MIN_WIDTH or not finite", () => {
    expect(pinSuffix("condition", 11)).toBe("")
    expect(pinSuffix("condition", Number.NaN)).toBe("")
    expect(pinSuffix("condition", -3)).toBe("")
  })

  test("appends the truncated condition and stays within the budget", () => {
    const budget = 12
    const suffix = pinSuffix("some very long condition that goes on and on", budget)
    expect(suffix.startsWith(" · pin: ")).toBe(true)
    expect(suffix.length).toBeLessThanOrEqual(" · pin: ".length + budget)
    const asciiSuffix = pinSuffix("some very long condition that goes on and on", budget, true)
    expect(asciiSuffix.endsWith("...")).toBe(true)
    expect(asciiSuffix.length).toBeLessThanOrEqual(" · pin: ".length + budget)
  })

  test("short condition renders whole without truncation", () => {
    expect(pinSuffix("ship it", 40)).toBe(" · pin: ship it")
  })

  test("empty and whitespace-only conditions yield empty", () => {
    expect(pinSuffix("   ", 40)).toBe("")
    expect(pinSuffix("", 40)).toBe("")
  })

  test("newlines are flattened before measuring", () => {
    expect(pinSuffix("line one\nline two", 40)).toBe(" · pin: line one line two")
  })
})

describe("pinBudget", () => {
  test("subtracts the pill text, the pin prefix, the caret, the right margin and extra reserved cells", () => {
    expect(pinBudget(80, "p".repeat(40))).toBe(80 - 40 - " · pin: ".length - 1 - 2)
    // Wide (East Asian) glyphs in the pill text budget by cells, not code units: 20 glyphs × 2 cells = 40 cells
    expect(pinBudget(80, "世".repeat(20))).toBe(80 - 40 - stringWidth(" · pin: ") - 1 - 2)
    // A live activity word is a separate node on the same row; its cells come out of the pin too.
    expect(pinBudget(80, "p".repeat(40), 10)).toBe(80 - 40 - " · pin: ".length - 1 - 2 - 10)
    expect(pinBudget(80, "p".repeat(40), Number.NaN)).toBe(pinBudget(80, "p".repeat(40)))
  })

  test("a pinned pill keeps its caret and right margin at the 80-column floor, with or without an activity badge", () => {
    // The real composition: model text (budgeted for the badge) + pinSuffix (budgeted again for it),
    // then the badge text node and the trailing " ▾" the accordion paints. Before the caret and badge
    // were reserved in pinBudget the row measured width+1 (or more with a badge), clipping the caret.
    const width = 80
    const goal = plainGoal({ condition: "keep the terminal tui display beautiful and legible across every history view", turns: 31 })
    // No badge: the pin still paints, truncated with an ellipsis, and the caret keeps its margin.
    const state = pillModel(goal, 2_520_000, false, Math.max(8, width - 1 - 2), 2).text
    const pinned = state + pinSuffix(goal.condition, pinBudget(width, state), false)
    expect(pinned).not.toBe(state)
    expect(pinned.endsWith("…")).toBe(true)
    // With a badge: the whole row fits; the pin's degradation ladder may drop the pin rather than clip the badge.
    for (const badge of [9, 11]) {
      const badgedState = pillModel(goal, 2_520_000, false, Math.max(8, width - 1 - 2 - badge), 2).text
      const badgedPinned = badgedState + pinSuffix(goal.condition, pinBudget(width, badgedState, badge), false)
      expect(badge + stringWidth(badgedPinned) + stringWidth(" ▾")).toBeLessThanOrEqual(width - 1)
    }
  })
})

describe("pillMotionNeeded", () => {
  test("a live goal that is working always breathes — presence, not an alarm", () => {
    expect(pillMotionNeeded({ working: true })).toBe(true)
    expect(pillMotionNeeded({ working: true, evaluating: false })).toBe(true)
  })

  test("all quiet is static — a waiting, paused or stuck goal never breathes", () => {
    expect(pillMotionNeeded({})).toBe(false)
    expect(pillMotionNeeded({ working: false, evaluating: false, flashing: false })).toBe(false)
  })

  test("the just-achieved flash alone drives the breath — the flash rides the same cadence as the evaluating swell", () => {
    expect(pillMotionNeeded({ flashing: true })).toBe(true)
  })

  test("evaluation and the completion flash drive the breath independently", () => {
    expect(pillMotionNeeded({ evaluating: true })).toBe(true)
    expect(pillMotionNeeded({ flashing: true })).toBe(true)
  })

  test("the flash window is a short, deliberate burst — sensible and bounded", () => {
    expect(ACK_FLASH_MS).toBeGreaterThan(0)
    expect(ACK_FLASH_MS).toBeLessThan(TERMINAL_ACK_MS)
  })
})

describe("terminalPill", () => {
  test("a finished single goal renders the acknowledgment with frozen elapsed and turns", () => {
    const model = terminalPill(plainGoal({ status: "achieved", turns: 4, elapsedMs: 1000 * 60 * 12 }), 1000 * 60 * 12)
    expect(model?.tone).toBe("achieved")
    expect(model?.text).toBe(`● goal achieved · 12m · 4 turns`)
  })

  test("an impossible verdict renders in the same goal grammar", () => {
    const model = terminalPill(plainGoal({ status: "impossible", turns: 9, elapsedMs: 1000 * 60 * 30 }), 1000 * 60 * 30)
    expect(model?.tone).toBe("impossible")
    expect(model?.text).toBe(`◌ goal impossible · 30m · 9 turns`)
  })

  test("a failed goal renders the failure tone and a goal with no verdict trail omits the turns segment", () => {
    const model = terminalPill(plainGoal({ status: "failed", turns: 0, history: [], elapsedMs: 1000 * 60 * 2 }), 1000 * 60 * 2)
    expect(model?.tone).toBe("failed")
    expect(model?.text).toBe(`✗ goal failed · 2m`)
    // A counters-behind-trail snapshot shows the trail's count, matching the live pill.
    const trailLed = terminalPill(plainGoal({ status: "failed", turns: 0, elapsedMs: 1000 * 60 * 2 }), 1000 * 60 * 2)
    expect(trailLed?.text).toBe(`✗ goal failed · 2m · 3 turns`)
  })

  test("a width budget caps the acknowledgment — it never paints past the cells it is given", () => {
    const wide = plainGoal({ status: "achieved", turns: 142, elapsedMs: 1000 * 60 * 60 * 30 })
    const unicode = terminalPill(wide, 1000 * 60 * 60 * 30, false, 24)
    expect(unicode?.text.endsWith("\u2026")).toBe(true)
    expect(stringWidth(unicode?.text ?? "")).toBeLessThanOrEqual(24)
    const ascii = terminalPill(wide, 1000 * 60 * 60 * 30, true, 24)
    expect(ascii?.text.endsWith("...")).toBe(true)
    expect(stringWidth(ascii?.text ?? "")).toBeLessThanOrEqual(24)
    // A budget the text fits stays byte-identical, and an absent budget keeps the wire-compatible output.
    expect(terminalPill(wide, 1000 * 60 * 60 * 30, true, 400)?.text).toBe(terminalPill(wide, 1000 * 60 * 60 * 30, true)?.text)
  })

  test("live and deliberately cleared goals render no acknowledgment", () => {
    expect(terminalPill(plainGoal({ status: "active" }), 0)).toBeUndefined()
    expect(terminalPill(plainGoal({ status: "paused" }), 0)).toBeUndefined()
    expect(terminalPill(plainGoal({ status: "cleared" }), 0)).toBeUndefined()
  })

  test("the acknowledgment window lasts 45s — long enough to notice, never furniture", () => {
    expect(TERMINAL_ACK_MS).toBe(45_000)
  })
})

describe("motionDisabled", () => {
  test("NO_COLOR and TERM=dumb each disable motion; other terminals keep it", () => {
    expect(motionDisabled({ NO_COLOR: "" })).toBe(true)
    expect(motionDisabled({ NO_COLOR: "1" })).toBe(true)
    expect(motionDisabled({ TERM: "dumb" })).toBe(true)
    expect(motionDisabled({ TERM: "xterm-256color" })).toBe(false)
    expect(motionDisabled({})).toBe(false)
  })
})

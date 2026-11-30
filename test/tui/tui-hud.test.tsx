/**
 * Headless tests for the HUD: pure model helpers in src/core/ui/hud.ts (pill label/tone,
 * failure-first-class remediation) and the compact card in
 * src/hud-card.tsx, including real mouse clicks via the test renderer's mock mouse.
 * Card clicks are hit-test assertions: the callbacks must fire at the cell the label occupies.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA, TextAttributes } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { HudCard, hudCardRows, cardRowPlan, CARD_VERTICAL_PADDING, cardWidth, pinBudget, footerCopyLabel, footerPinLabel, footerButtonCells, dialogFooterTier, DIALOG_FOOTER_FULL_HINT, DIALOG_FOOTER_SHORT_HINT, type HudCardTheme } from "../../src/hud-card.tsx"
import { pillModel, currentTurnCount, breathGlyph, breathCrest, BREATH_PERIOD_MS, BREATH_PHASE_MS, BREATH_REST, hudArmEnabled, remediationFor, pinSuffix, motionDisabled, terminalPill, TERMINAL_ACK_MS, ACK_FLASH_MS, pillMotionNeeded, stateAccentColor, borderAccentColor, verdictAccentColor, verdictEntryAccentColor, achievedAckAccentColor, fixAccentColor, evaluatorHint, EVALUATOR_HINT_CARD, EVALUATOR_HINT_FULL, contextMenuRows, nextMenuIndex, CONTEXT_MENU_CLEAR, staleUnprovenSessionIDs, staleRecentlyTerminalSessionIDs, expiredTerminalSessionIDs, STALE_LIVE_ENTRY_MS, RECENT_TERMINAL_WINDOW_MS } from "../../src/core/ui/hud.ts"
import stringWidth from "string-width"
import { GOAL_GLYPH, goalGlyph } from "../../src/core/ui/format.ts"
import { HistoryBlock } from "../../src/tui-history.tsx"
import type { GoalSnapshot, Verdict } from "../../src/core/foundation/types.ts"

const theme: HudCardTheme = {
  text: {
    base: RGBA.fromHex("#e8e8e8"),
    muted: RGBA.fromHex("#a0a0a0"),
    faint: RGBA.fromHex("#6f6f6f"),
    feedback: {
      info: { base: RGBA.fromHex("#6cb6ff") },
      warning: { base: RGBA.fromHex("#e0af3c") },
      error: { base: RGBA.fromHex("#ff6c6c") },
    },
  },
  border: { base: RGBA.fromHex("#3f3f3f") },
  background: { raised: { high: RGBA.fromHex("#161616") } },
}

const now = 1_800_000_000_000
const baseline = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const verdicts = (list: Verdict[]): GoalSnapshot["history"] =>
  list.map((verdict, index) => ({ turn: index + 1, verdict, reason: verdict === "met" ? "done" : "not yet", at: now - 1000 * 60 * (list.length - index) }))

const plainGoal = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal_hud",
  sessionID: "ses_hud",
  directory: "/tmp/hud",
  condition: "make every loop iteration visible at a glance",
  status: "active",
  reason: "Evaluator: not yet",
  setAt: now - 1000 * 60 * 42,
  startedAt: now - 1000 * 60 * 42,
  turns: 4,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline,
  history: verdicts(["met", "not_met", "met"]),
  elapsedMs: 1000 * 60 * 12,
  evaluating: false,
  waiting: false,
  ...overrides,
})

const render = async (node: () => JSX.Element, width = 80, height = 12): Promise<{ frame: string; setup: Awaited<ReturnType<typeof testRender>> }> => {
  const setup = await testRender(node, { width, height })
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  return { frame, setup }
}

/** Locate the first cell of `needle` in the captured frame (row, column), or undefined. */
const find = (frame: string, needle: string): { x: number; y: number } | undefined => {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y += 1) {
    const x = lines[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  return undefined
}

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

describe("remediationFor", () => {
  test("failed goal renders an error remediation with the reset hint", () => {
    const fix = remediationFor(plainGoal({ status: "failed", reason: "provider exploded" }))
    expect(fix?.tone).toBe("error")
    expect(fix?.text).toContain("/goal clear")
  })

  test("an impossible verdict renders a rephrase-or-clear remediation", () => {
    const fix = remediationFor(plainGoal({ status: "impossible", reason: "no feasible path" }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("rephrase")
    expect(fix?.text).toContain("/goal clear")
  })

  test("a 3x not_met streak renders the verifyCommand suggestion", () => {
    const fix = remediationFor(plainGoal({ history: verdicts(["met", "not_met", "not_met", "not_met"]) }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("3x not_met in a row")
    expect(fix?.text).toContain("evaluator.verifyCommand")
  })

  test("nominal goal renders no remediation", () => {
    expect(remediationFor(plainGoal())).toBeUndefined()
  })

  test("an unrecoverable failure outranks a verdict streak", () => {
    const fix = remediationFor(plainGoal({ status: "failed", history: verdicts(["not_met", "not_met", "not_met"]) }))
    expect(fix?.tone).toBe("error")
  })

  test("3 failed turns in a row render the check-provider remediation", () => {
    const fix = remediationFor(plainGoal({ retries: 4 }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("4 failed turns in a row")
    expect(fix?.text).toContain("provider")
    expect(fix?.text).toContain("/goal clear")
  })

  test("two failed turns are not remediation-worthy yet", () => {
    expect(remediationFor(plainGoal({ retries: 2 }))).toBeUndefined()
  })

  test("an impossible verdict outranks a stuck retry loop", () => {
    const fix = remediationFor(plainGoal({ status: "impossible", retries: 5 }))
    expect(fix?.text).toContain("rephrase")
  })

  test("a stuck retry outranks a verdict streak", () => {
    const fix = remediationFor(plainGoal({ retries: 3, history: verdicts(["not_met", "not_met", "not_met"]) }))
    expect(fix?.text).toContain("failed turns")
  })
})

describe("remediationFor paused", () => {
  test("a cap-paused goal gets the cap remedy, never a resume hint", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "cap" }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("turn cap reached")
    expect(fix?.text).toContain("will not extend it")
    expect(fix?.text).not.toContain("message to resume")
  })

  test("a stall-paused goal gets the nudge remedy with the stall count", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "stall", stall: 4 }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("no tool use for 4 turns")
    expect(fix?.text).toContain("send a message to resume")
  })

  test("a non-finite stall counter renders 0 turns, never NaN/Infinity", () => {
    for (const stall of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "stall", stall }))
      expect(fix?.text).toContain("no tool use for 0 turns")
      expect(fix?.text).not.toMatch(/NaN|Infinity/)
    }
  })

  test("a user-interrupted pause gets the resume remedy", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "user" }))
    expect(fix?.text).toBe("interrupted · send a message to resume")
  })

  test("a usage-limit pause names the separate-model escape hatch and the resume remedy", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "usage_limit" }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("free usage limit")
    expect(fix?.text).toContain("evaluator.model")
    expect(fix?.text).toContain("send a message to resume")
  })

  test("a paused record persisted before pauseCause falls back to the generic remedy", () => {
    const fix = remediationFor(plainGoal({ status: "paused" }))
    expect(fix?.text).toBe("paused · send a message to resume, or /goal clear")
  })

  test("a paused goal outranks a stuck retry loop", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "user", retries: 6 }))
    expect(fix?.text).toContain("interrupted")
  })
})

describe("remediationFor failed", () => {
  test("a failed goal with a classifier label names the cause, not just the state", () => {
    const fix = remediationFor(plainGoal({ status: "failed", failureLabel: "authentication failure" }))
    expect(fix?.tone).toBe("error")
    expect(fix?.text).toBe("authentication failure - /goal clear to reset")
  })

  test("a failed record persisted before failureLabel falls back to the generic remedy", () => {
    const fix = remediationFor(plainGoal({ status: "failed" }))
    expect(fix?.text).toBe("goal failed - /goal clear to reset")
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

describe("accent mappers (reduced color)", () => {
  test("stateAccentColor collapses to base for live/terminal words and faint for cleared under mono", () => {
    for (const status of ["active", "paused", "achieved", "impossible", "failed"]) {
      expect(stateAccentColor(theme, status, false, true)).toBe(theme.text.base)
    }
    expect(stateAccentColor(theme, "cleared", false, true)).toBe(theme.text.faint)
    // Color mode sanity: the mappings the mono path bypasses stay intact.
    expect(stateAccentColor(theme, "active", false, false)).toBe(theme.text.feedback.info.base)
    expect(stateAccentColor(theme, "active", true, false)).toBe(theme.text.feedback.warning.base)
    expect(stateAccentColor(theme, "failed", false, false)).toBe(theme.text.feedback.error!.base)
  })

  test("borderAccentColor under mono defers to the border override or faint, never the amber family", () => {
    expect(borderAccentColor(theme, "active", {}, true)).toBe(theme.border?.base ?? theme.text.faint)
    expect(borderAccentColor(theme, "impossible", {}, true)).toBe(theme.border?.base ?? theme.text.faint)
    expect(borderAccentColor(theme, "achieved", {}, false)).toBe(theme.text.feedback.info.base)
    expect(borderAccentColor(theme, "paused", {}, false)).toBe(theme.text.feedback.warning.base)
    expect(borderAccentColor(theme, "active", { hot: true }, false)).toBe(theme.text.feedback.warning.base)
  })

  test("verdictAccentColor under mono keeps met/impossible in base and others faint", () => {
    expect(verdictAccentColor(theme, "met", true)).toBe(theme.text.base)
    expect(verdictAccentColor(theme, "impossible", true)).toBe(theme.text.base)
    expect(verdictAccentColor(theme, "not_met", true)).toBe(theme.text.faint)
    expect(verdictAccentColor(theme, "met", false)).toBe(theme.text.feedback.info.base)
    expect(verdictAccentColor(theme, "not_met", false)).toBe(theme.text.faint)
  })

  test("fixAccentColor under mono renders base for both tones", () => {
    expect(fixAccentColor(theme, "warning", true)).toBe(theme.text.base)
    expect(fixAccentColor(theme, "error", true)).toBe(theme.text.base)
    expect(fixAccentColor(theme, "error", false)).toBe(theme.text.feedback.error!.base)
    expect(fixAccentColor(theme, "warning", false)).toBe(theme.text.feedback.warning.base)
  })
  test("verdictEntryAccentColor paints the three-way work ledger", () => {
    const withSuccess = { ...theme, text: { ...theme.text, feedback: { ...theme.text.feedback, success: { base: RGBA.fromHex("#3fb950") } } } } as HudCardTheme
    // work produced: green on hosts exposing success, the pre-existing info blue everywhere else
    expect(verdictEntryAccentColor(withSuccess, { verdict: "met", toolCalls: 3 }, false)).toBe(withSuccess.text.feedback.success!.base)
    expect(verdictEntryAccentColor(theme, { verdict: "met", toolCalls: 3 }, false)).toBe(theme.text.feedback.info.base)
    // already satisfied at HEAD: blue in both themes
    expect(verdictEntryAccentColor(withSuccess, { verdict: "met", toolCalls: 0 }, false)).toBe(theme.text.feedback.info.base)
    expect(verdictEntryAccentColor(theme, { verdict: "met", toolCalls: 0 }, false)).toBe(theme.text.feedback.info.base)
    // state inspection only: amber for a zero-tool not_met; a worked not_met stays faint
    expect(verdictEntryAccentColor(theme, { verdict: "not_met", toolCalls: 0 }, false)).toBe(theme.text.feedback.warning.base)
    expect(verdictEntryAccentColor(theme, { verdict: "not_met", toolCalls: 7 }, false)).toBe(theme.text.faint)
    // impossible keeps the amber family at zero tools; absent toolCalls reads as "unknown" — the pre-toolCalls path, never fabricated as work or inspection
    expect(verdictEntryAccentColor(theme, { verdict: "impossible", toolCalls: 0 }, false)).toBe(theme.text.feedback.warning.base)
    expect(verdictEntryAccentColor(withSuccess, { verdict: "met" }, false)).toBe(withSuccess.text.feedback.info.base)
  })

  test("achievedAckAccentColor paints the completion flash green only on measured work", () => {
    const withSuccess = { ...theme, text: { ...theme.text, feedback: { ...theme.text.feedback, success: { base: RGBA.fromHex("#3fb950") } } } } as HudCardTheme
    const worked = [{ verdict: "not_met" as const, toolCalls: 4 }, { verdict: "met" as const, toolCalls: 9 }]
    const head = [{ verdict: "met" as const, toolCalls: 0 }]
    const unknown = [{ verdict: "met" as const }]
    // worked met flashes green; hosts without a success token paint exactly the prior info blue
    expect(achievedAckAccentColor(withSuccess, worked, false)).toBe(withSuccess.text.feedback.success!.base)
    expect(achievedAckAccentColor(theme, worked, false)).toBe(theme.text.feedback.info.base)
    // already satisfied at HEAD stays info blue even on a success-capable host
    expect(achievedAckAccentColor(withSuccess, head, false)).toBe(theme.text.feedback.info.base)
    // unknown toolCalls is never upgraded to green — the pre-toolCalls path
    expect(achievedAckAccentColor(withSuccess, unknown, false)).toBe(withSuccess.text.feedback.info.base)
    // absent or empty history stays info blue
    expect(achievedAckAccentColor(withSuccess, undefined, false)).toBe(withSuccess.text.feedback.info.base)
    expect(achievedAckAccentColor(withSuccess, [], false)).toBe(withSuccess.text.feedback.info.base)
    // a non-met final verdict (cleared-then-achieved shapes) stays info blue
    expect(achievedAckAccentColor(withSuccess, [{ verdict: "impossible" as const, toolCalls: 3 }], false)).toBe(withSuccess.text.feedback.info.base)
    // mono paints base — met's mono posture in the accent mappers
    expect(achievedAckAccentColor(withSuccess, worked, true)).toBe(theme.text.base)
  })

  test("verdictEntryAccentColor under mono drops the hue — the glyph shape carries the signal", () => {
    expect(verdictEntryAccentColor(theme, { verdict: "met", toolCalls: 0 }, true)).toBe(theme.text.base)
    expect(verdictEntryAccentColor(theme, { verdict: "met", toolCalls: 9 }, true)).toBe(theme.text.base)
    expect(verdictEntryAccentColor(theme, { verdict: "not_met", toolCalls: 0 }, true)).toBe(theme.text.faint)
    expect(verdictEntryAccentColor(theme, { verdict: "impossible", toolCalls: 0 }, true)).toBe(theme.text.base)
  })
})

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

describe("footerButtonCells / dialogFooterTier", () => {
  test("a button costs its label plus four cells of chrome (brackets + 1 cell padding each side)", () => {
    expect(footerButtonCells("clear")).toBe(9)
    expect(footerButtonCells("clear goal")).toBe(14)
    expect(footerButtonCells("pin condition")).toBe(17)
    expect(footerButtonCells("✓ copied")).toBe(12)
  })

  test("80 columns paints compact in every state — the floor always holds", () => {
    for (const copied of [false, true]) for (const pinned of [false, true]) {
      expect(dialogFooterTier(80, copied, pinned)).toEqual({ wide: false, roomy: false })
    }
  })

  test("chrome glyphs demote to ASCII under reduced color (goal marker, copy ack)", () => {
    expect(goalGlyph(false)).toBe(GOAL_GLYPH)
    expect(goalGlyph(true)).toBe("*")
    expect(footerCopyLabel(true, true, true)).toBe("+ copied")
    expect(footerCopyLabel(true, true, false)).toBe("✓ copied")
    // both acknowledgment labels measure the same cells — the tier arithmetic is state-independent
    expect(footerButtonCells("+ copied")).toBe(footerButtonCells("✓ copied"))
  })

  test("the breath and acknowledgment glyphs demote to ASCII under reduced color, never a broken glyph", () => {
    const achieved = plainGoal({ status: "achieved", turns: 4, elapsedMs: 1000 * 60 * 12 })
    expect(terminalPill(achieved, 1000 * 60 * 12, true)?.text.startsWith("+ goal achieved")).toBe(true)
    expect(terminalPill(achieved, 1000 * 60 * 12, false)?.text.startsWith("● goal achieved")).toBe(true)
    const impossible = plainGoal({ status: "impossible" })
    expect(terminalPill(impossible, 1000 * 60 * 12, true)?.text.startsWith("? goal impossible")).toBe(true)
    const failed = plainGoal({ status: "failed", turns: 0 })
    expect(terminalPill(failed, 1000 * 60 * 12, true)?.text.startsWith("x goal failed")).toBe(true)
    const active = plainGoal({ status: "active" })
    expect(pillModel(active, 1000 * 60 * 12, true).text.startsWith("* goal active")).toBe(true)
    expect(pillModel(active, 1000 * 60 * 12, false).text.startsWith("\u25CB goal active")).toBe(true)
    expect(pillModel(active, 1000 * 60 * 12, false, Number.POSITIVE_INFINITY, 2).text.startsWith("\u25CE goal active")).toBe(true)
  })

  test("the compact band prices in BOTH ClampedColumn paddings (width−2) — the audit's A1 frame-accounting fix", () => {
    expect(dialogFooterTier(92, false, false)).toEqual({ wide: false, roomy: false })
    expect(dialogFooterTier(92, false, true)).toEqual({ wide: false, roomy: false })
    // the copied label is narrower than "copy condition", so a copied button already fits at 90
    expect(dialogFooterTier(90, true, false).roomy).toBe(true)
    expect(dialogFooterTier(95, false, false).roomy).toBe(false)
    expect(dialogFooterTier(96, false, false).roomy).toBe(true)  // 41 + 53 == width−2
    expect(dialogFooterTier(97, false, true).roomy).toBe(false)  // unpin condition costs two more cells
    expect(dialogFooterTier(98, false, true).roomy).toBe(true)   // 41 + 55 == width−2
  })

  test("the full hint unlocks only when the whole row fits the budget (width−2)", () => {
    expect(dialogFooterTier(112, true, false).wide).toBe(false)
    expect(dialogFooterTier(113, true, false).wide).toBe(true)   // copied: 64 + 47 == width−2
    expect(dialogFooterTier(118, false, false).wide).toBe(false)
    expect(dialogFooterTier(119, false, false).wide).toBe(true)  // 64 + 53 == width−2
    expect(dialogFooterTier(120, false, true).wide).toBe(false)  // unpin condition costs two more cells
    expect(dialogFooterTier(121, false, true).wide).toBe(true)   // 64 + 55 == width−2
    expect(dialogFooterTier(140, false, false)).toEqual({ wide: true, roomy: true })
  })
})

describe("footerPinLabel", () => {
  test("the object noun survives the toggle at the roomy tier; compact tiers use the bare verbs", () => {
    expect(footerPinLabel(false, true)).toBe("pin condition")
    expect(footerPinLabel(true, true)).toBe("unpin condition")
    expect(footerPinLabel(false, false)).toBe("pin")
    expect(footerPinLabel(true, false)).toBe("unpin")
  })
})

describe("dialog footer hints", () => {
  test("no tier repeats the Esc chord — it stays in the host dialog chrome", () => {
    expect(DIALOG_FOOTER_FULL_HINT).not.toContain("esc")
    expect(DIALOG_FOOTER_SHORT_HINT).not.toContain("esc")
  })

  test("both hints document the two plugin chords; the full hint also documents paging", () => {
    for (const hint of [DIALOG_FOOTER_FULL_HINT, DIALOG_FOOTER_SHORT_HINT]) {
      expect(hint).toContain("p pin")
      expect(hint).toContain("c copy")
    }
    expect(DIALOG_FOOTER_FULL_HINT).toContain("pgup/pgdn")
    expect(DIALOG_FOOTER_SHORT_HINT).not.toContain("pgup")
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

describe("cardRowPlan under a ceiling (render)", () => {
  // fresh goal with one spend estimate: hint + spend both painted by default
  const hinted = () =>
    plainGoal({ turns: 0, history: [], spend: { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 } })

  test("under a ceiling the teaching hint gives way to the rows below it", async () => {
    const { frame } = await render(() => (
      <HudCard goal={hinted()} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={8} />
    ), 80, 12)
    expect(frame).not.toContain("the evaluator reads only the transcript") // teaching row dropped
    expect(frame).toContain("spend") // cost row still painted
    expect(frame).toContain("esc")
  })

  test("tightened further, the spend row also gives way — the actions row never does", async () => {
    const { frame } = await render(() => (
      <HudCard goal={hinted()} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={6} />
    ), 80, 12)
    expect(frame).not.toContain("the evaluator reads only the transcript")
    expect(frame).not.toContain("spend")
    expect(frame).toContain("clear goal")
    expect(frame).toContain("esc")
  })

  test("a brutal ceiling drops the remediation — the actions row and esc always survive", async () => {
    const hot = plainGoal({ turns: 0, history: [], retries: 4 })
    const { frame } = await render(() => (
      <HudCard goal={hot} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={6} />
    ), 80, 12)
    expect(frame).not.toContain("failed turns in a row") // remediation (last rung) gave way
    expect(frame).toContain("esc") // the dismiss affordance never drops
  })

  test("a ceiling with one row to spare keeps the remediation", async () => {
    const hot = plainGoal({ turns: 0, history: [], retries: 4 })
    const { frame } = await render(() => (
      <HudCard goal={hot} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={8} />
    ), 80, 12)
    expect(frame).toContain("failed turns in a row")
    expect(frame).toContain("esc")
  })

  test("under mono the last-verdict row paints the ASCII glyph, not Unicode", async () => {
    const { frame } = await render(() => (
      <HudCard goal={plainGoal({ turns: 3 })} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} mono />
    ), 80, 12)
    expect(frame).toContain("+")
    expect(frame).not.toContain("✓")
    expect(frame).toContain("met · this turn")
  })

  test("without a ceiling every row paints — nothing regresses", async () => {
    const { frame } = await render(() => (
      <HudCard goal={hinted()} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ), 80, 14)
    expect(frame).toContain("the evaluator reads only the transcript")
    expect(frame).toContain("spend")
  })
})

describe("contextMenuRows + nextMenuIndex (the keyboard arm's pure model)", () => {
  test("the five rows paint in a fixed order; the payload rows follow their wiring, the clear row is the only danger and always last", () => {
    const rows = contextMenuRows({ hasReason: false, hasDossier: false })
    expect(rows.map((row) => row.id)).toEqual(["copy-condition", "copy-reason", "copy-dossier", "save-dossier", "clear"])
    expect(rows.map((row) => row.enabled)).toEqual([true, false, false, false, true])
    expect(rows.map((row) => row.danger)).toEqual([false, false, false, false, true])
    const wired = contextMenuRows({ hasReason: true, hasDossier: true })
    expect(wired.map((row) => row.enabled)).toEqual([true, true, true, true, true])
    expect(wired[4]!.id).toBe(CONTEXT_MENU_CLEAR) // the host's destructive row is always last
    const dossierOnly = contextMenuRows({ hasReason: false, hasDossier: true })
    expect(dossierOnly.map((row) => row.enabled)).toEqual([true, false, true, true, true])
  })

  test("arrow selection wraps at both ends and skips disabled rows", () => {
    const rows = contextMenuRows({ hasReason: false, hasDossier: false }) // 0 and 4 enabled
    expect(nextMenuIndex(0, 1, rows)).toBe(4) // straight past the three disabled rows
    expect(nextMenuIndex(4, 1, rows)).toBe(0) // wraps to the top
    expect(nextMenuIndex(0, -1, rows)).toBe(4) // backwards past the guard rail
    expect(nextMenuIndex(4, -1, rows)).toBe(0)
    const partial = contextMenuRows({ hasReason: false, hasDossier: true }) // 0, 2, 3, 4 enabled
    expect(nextMenuIndex(1, 1, partial)).toBe(2) // the first dossier row follows the reason row
    expect(nextMenuIndex(3, 1, partial)).toBe(4) // save dossier -> clear
    const wired = contextMenuRows({ hasReason: true, hasDossier: true })
    expect(nextMenuIndex(0, 1, wired)).toBe(1) // no rows skipped when everything is wired
    expect(nextMenuIndex(2, 1, wired)).toBe(3)
  })

  test("a delta that is a multiple of the row count still lands on an enabled row (never the resting one)", () => {
    // A two-row menu with the second row inert: stepping by ±2 used to walk in place on every pass and
    // fall back to the resting index — a disabled row — while row 0 was live.
    const rows = [{ enabled: true }, { enabled: false }]
    expect(nextMenuIndex(1, 2, rows)).toBe(0)
    expect(nextMenuIndex(1, -2, rows)).toBe(0)
    expect(nextMenuIndex(0, 3, rows)).toBe(0) // reduced to one step, forward past the inert row
    const five = contextMenuRows({ hasReason: false, hasDossier: false }) // 0 and 4 live
    expect(nextMenuIndex(0, 5, five)).toBe(4) // a full lap reduces to a single step
    expect(nextMenuIndex(4, 10, five)).toBe(0)
  })
  test("delta 0 is a no-move, not a silent advance", () => {
    const rows = [{ enabled: true }, { enabled: true }]
    expect(nextMenuIndex(0, 0, rows)).toBe(0)
    expect(nextMenuIndex(3, 0, rows)).toBe(1) // the resting index still normalizes
  })
  test("property: any non-zero delta lands in range on an enabled row whenever one exists", () => {
    for (let n = 1; n <= 5; n += 1) {
      for (let mask = 0; mask < 1 << n; mask += 1) {
        const rows = Array.from({ length: n }, (_, i) => ({ enabled: ((mask >> i) & 1) === 1 }))
        if (!rows.some((row) => row.enabled)) continue
        for (let index = -2; index <= n + 2; index += 1) {
          for (const delta of [-7, -2, -1, 1, 2, 7]) {
            const out = nextMenuIndex(index, delta, rows)
            expect(out).toBeGreaterThanOrEqual(0)
            expect(out).toBeLessThan(n)
            expect(rows[out]!.enabled).toBe(true)
          }
        }
      }
    }
  })
  test("all-disabled payload selection stays put — the loop terminates", () => {
    const disabled = [{ enabled: false }, { enabled: false }]
    expect(nextMenuIndex(0, 1, disabled)).toBe(0)
    expect(nextMenuIndex(1, -1, disabled)).toBe(1)
    expect(nextMenuIndex(7, 1, disabled)).toBe(1) // out-of-range resting index normalizes too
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

describe("footerCopyLabel", () => {
  test("a fresh copy button reads copy condition with cells to spare and copy below 96", () => {
    expect(footerCopyLabel(false, true)).toBe("copy condition")
    expect(footerCopyLabel(false, false)).toBe("copy")
  })

  test("after a copy the button acknowledges with ✓ copied at either width", () => {
    expect(footerCopyLabel(true, true)).toBe("✓ copied")
    expect(footerCopyLabel(true, false)).toBe("✓ copied")
  })
})

describe("HudCard", () => {
  test("armed state renders condition, now row, last verdict and both actions", async () => {
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("condition")
    expect(frame).toContain("make every loop iter")
    expect(frame).toContain("now")
    expect(frame).toContain("active")
    expect(frame).toContain("last")
    expect(frame).toContain("met")
    expect(frame).toContain("[details]")
    expect(frame).toContain("[clear goal]")
    expect(frame).toContain("[esc]")
    expect(frame).not.toContain("fix")
    await setup.renderer.destroy()
  })
  test("stuck-retrying state renders the stuck word and the retry remediation", async () => {
    const goal = plainGoal({ retries: 4 })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("stuck")
    expect(frame).toContain("4 failed turns in a row")
    expect(frame).not.toContain("active")
    await setup.renderer.destroy()
  })

  test("a stuck retry renders the exact remediation, never a vague warning", async () => {
    const goal = plainGoal({ retries: 4 })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("fix")
    expect(frame).toContain("4 failed turns in a row")
    expect(frame).toContain("check provider quota")
    await setup.renderer.destroy()
  })

  test("a snapshot with spend renders the spend row with tokens and cost", async () => {
    const goal = plainGoal({ spend: { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 } })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("spend")
    expect(frame).toContain("in ·")
    expect(frame).toContain("out")
    expect(frame).toContain("$0.42")
    await setup.renderer.destroy()
  })

  test("the spend row never clips its cost at the clamp-floor width — cached drops, the cost stays whole", async () => {
    const spend = { cost: 0.9, input: 1_480_000, output: 2_100, reasoning: 0, cacheRead: 739_000, cacheWrite: 0 }
    const narrow = await render(() => (
      <HudCard goal={plainGoal({ spend })} theme={theme} elapsedMs={() => 1000 * 60 * 42} nowMs={() => now} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} width={52} />
    ), 52, 12)
    expect(narrow.frame).toContain("2.22M in")
    expect(narrow.frame).toContain("$0.90")
    expect(narrow.frame).not.toContain("cached")
    const wide = await render(() => (
      <HudCard goal={plainGoal({ spend })} theme={theme} elapsedMs={() => 1000 * 60 * 42} nowMs={() => now} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ), 80, 12)
    expect(wide.frame).toContain("739k cached")
    expect(wide.frame).toContain("$0.90")
  })

  test("a snapshot without spend renders no spend row — the row is a promise, not a placeholder", async () => {
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).not.toContain("spend")
    await setup.renderer.destroy()
  })

  test("failed state renders the reset remediation", async () => {
    const goal = plainGoal({ status: "failed", reason: "provider exploded" })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("fix")
    expect(frame).toContain("/goal clear")
    expect(frame).toContain("failed")
    expect(frame).not.toContain("active")
    await setup.renderer.destroy()
  })

  test("achieved terminal goal renders a truthful now row, never a live-looking one", async () => {
    const goal = plainGoal({ status: "achieved", turns: 9, reason: "all checks pass" })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 38} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("achieved")
    expect(frame).not.toContain("active")
    await setup.renderer.destroy()
  })

  test("clicking the condition row copies the full condition", async () => {
    let copied: string | undefined
    const goal = plainGoal()
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={(c) => { copied = c }} />
    ))
    const at = find(frame, "make every loop")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(copied).toBe(goal.condition)
    await setup.renderer.destroy()
  })

  test("clicking [details], [clear goal] and [esc] fires the wired callbacks", async () => {
    const fired: string[] = []
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => fired.push("close")} onDetails={() => fired.push("details")} onClear={() => fired.push("clear")} onCopyCondition={() => {}} />
    ))
    const details = find(frame, "[details]")
    const clear = find(frame, "[clear goal]")
    const esc = find(frame, "[esc]")
    expect(details && clear && esc).toBeDefined()
    await setup.mockMouse.click(details!.x + 2, details!.y)
    await setup.mockMouse.click(clear!.x + 2, clear!.y)
    await setup.mockMouse.click(esc!.x + 2, esc!.y)
    await setup.renderOnce()
    expect(fired).toEqual(["details", "clear", "close"])
    await setup.renderer.destroy()
  })

  test("unpinned card renders [pin]; clicking it fires onTogglePin", async () => {
    const fired: string[] = []
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} pinned={false} onTogglePin={() => fired.push("pin")} />
    ))
    expect(frame).toContain("[pin]")
    expect(frame).not.toContain("[unpin]")
    const pin = find(frame, "[pin]")
    expect(pin).toBeDefined()
    await setup.mockMouse.click(pin!.x + 1, pin!.y)
    await setup.renderOnce()
    expect(fired).toEqual(["pin"])
    await setup.renderer.destroy()
  })

  test("pinned card renders [unpin]; clicking it fires onTogglePin", async () => {
    const fired: string[] = []
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} pinned={true} onTogglePin={() => fired.push("unpin")} />
    ))
    expect(frame).toContain("[unpin]")
    const unpin = find(frame, "[unpin]")
    expect(unpin).toBeDefined()
    await setup.mockMouse.click(unpin!.x + 2, unpin!.y)
    await setup.renderOnce()
    expect(fired).toEqual(["unpin"])
    await setup.renderer.destroy()
  })

  test("without onTogglePin the card renders no pin button (back-compat)", async () => {
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).not.toContain("[pin]")
    expect(frame).not.toContain("[unpin]")
    await setup.renderer.destroy()
  })
})

describe("hudArmEnabled", () => {
  test("the card arms only with a live goal and no dialog owning the screen", () => {
    expect(hudArmEnabled(true, false)).toBe(true)
    expect(hudArmEnabled(false, false)).toBe(false)
    expect(hudArmEnabled(true, true)).toBe(false)
    expect(hudArmEnabled(false, true)).toBe(false)
  })
})

describe("zero-work met verdicts in the card", () => {
  test("the card's last-verdict row paints the hollow glyph for a zero-tool met landing", async () => {
    const goal = plainGoal({ history: [{ turn: 1, verdict: "met", reason: "already held at HEAD", at: now - 1000 * 60 * 3, toolCalls: 0 }] })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ), 80, 12)
    expect(frame).toContain("○")
    expect(frame).toContain("met")
    await setup.renderer.destroy()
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

  test("on a 120-column terminal the condition row shows past the 42-cell default budget", async () => {
    const marker = "x".repeat(60)
    const condition = marker + "y".repeat(20)
    const wide = await testRender(() => <HudCard goal={plainGoal({ condition })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />, { width: 120, height: 24 })
    await wide.renderOnce()
    const wideFrame = wide.captureCharFrame()
    expect(wideFrame).toContain(marker)          // 88-cell card → 65-cell budget: all 60 x's fit
    await wide.renderer.destroy()
    const fixed = await testRender(() => <HudCard goal={plainGoal({ condition })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} width={64} />, { width: 120, height: 24 })
    await fixed.renderOnce()
    const fixedFrame = fixed.captureCharFrame()
    expect(fixedFrame).toContain("x".repeat(38) + "…")   // explicit override keeps the 64-cell budget: truncates (25-cell furniture incl. the always-mounted affordance cell)
    await fixed.renderer.destroy()
  })
})

describe("per-turn spend in the why ledger", () => {
  const spend = (cost: number) => ({ cost, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 })

  test("each verdict row paints its own turn's cost beside the timing furniture", async () => {
    const goal = plainGoal({
      history: [
        { turn: 1, verdict: "not_met", reason: "not yet", at: now - 1000 * 60 * 9, toolCalls: 4, spend: spend(0.31) },
        { turn: 2, verdict: "met", reason: "already held at HEAD", at: now - 1000 * 60 * 3, toolCalls: 0, spend: spend(0.42) },
      ],
    })
    const setup = await testRender(() => <HistoryBlock goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />, { width: 112, height: 24 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("$0.31")
    expect(frame).toContain("$0.42")
    await setup.renderer.destroy()
  })

  test("the reason column aligns across rows despite verdict and turn-width variance", async () => {
    const goal = plainGoal({
      history: [
        { turn: 3, verdict: "met", reason: "short-verdict-row", at: now - 1000 * 60 * 9, toolCalls: 4 },
        { turn: 29, verdict: "not_met", reason: "wide-not-met-row", at: now - 1000 * 60 * 3, toolCalls: 0 },
      ],
    })
    const setup = await testRender(() => <HistoryBlock goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />, { width: 112, height: 24 })
    await setup.renderOnce()
    const lines = setup.captureCharFrame().split("\n")
    const a = lines.findIndex((l) => l.includes("short-verdict-row"))
    const b = lines.findIndex((l) => l.includes("wide-not-met-row"))
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(lines[a]!.indexOf("short-verdict-row")).toBe(lines[b]!.indexOf("wide-not-met-row"))
    await setup.renderer.destroy()
  })

  test("a verdict from a record without spend paints no cost at all", async () => {
    const setup = await testRender(() => <HistoryBlock goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />, { width: 112, height: 24 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("$")
    await setup.renderer.destroy()
  })
})

describe("HudCard context menu — keyboard selection paints like hover", () => {
  test("a controlled menuSelected paints exactly that row bold; leaving the menu unwired defaults the first row", async () => {
    const { setup } = await render(() => (
      <HudCard goal={plainGoal({ reason: "evaluator stuck" })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} onCopyReason={() => {}} contextOpen={true} menuSelected={() => 1} />
    ))
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const byText = (needle: string) => spans.find((span) => span.text === needle)
    const reasonRow = byText("copy evaluator reason")
    expect(reasonRow).toBeDefined()
    // Color arm: the selected row paints base; the resting rows keep their resting hues (muted / faint) — never an underline.
    expect((reasonRow!.fg as RGBA).equals(RGBA.fromHex("#e8e8e8"))).toBe(true)
    expect((byText("copy condition")!.fg as RGBA).equals(RGBA.fromHex("#a0a0a0"))).toBe(true)
    expect((byText("copy dossier")!.fg as RGBA).equals(RGBA.fromHex("#6f6f6f"))).toBe(true) // disabled row stays faint — inert never lights up
    expect((reasonRow!.attributes & TextAttributes.UNDERLINE) === 0).toBe(true)
    await setup.renderer.destroy()
  })

  test("the clear row paints bold under the selection, hue stays the danger contract (mono keeps the word)", async () => {
    const { setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} mono={true} contextOpen={true} menuSelected={() => 4} />
    ), 80, 18)
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const clearRow = spans.find((span) => span.text === "clear goal")
    expect(clearRow).toBeDefined()
    expect(clearRow!.attributes & TextAttributes.BOLD).not.toBe(0)
    await setup.renderer.destroy()
  })
})

describe("staleUnprovenSessionIDs", () => {
  const liveEntry = (overrides: Partial<GoalSnapshot> = {}, receivedAt: number | undefined = now) =>
    ({ goal: plainGoal(overrides), receivedAt })
  test("returns sessions whose live snapshot is older than the floor", () => {
    const entries = {
      ses_1: liveEntry({}, now - STALE_LIVE_ENTRY_MS),
      ses_2: liveEntry({}, now - STALE_LIVE_ENTRY_MS - 1),
    }
    expect(staleUnprovenSessionIDs(entries, now).sort()).toEqual(["ses_1", "ses_2"])
  })
  test("excludes terminal goals", () => {
    const entries = {
      ses_achieved: liveEntry({ status: "achieved" }, now - STALE_LIVE_ENTRY_MS - 1),
      ses_cleared: liveEntry({ status: "cleared" }, now - STALE_LIVE_ENTRY_MS - 1),
    }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual([])
  })
  test("leaves fresh live snapshots alone", () => {
    const entries = { ses_fresh: liveEntry({}, now - STALE_LIVE_ENTRY_MS + 1000) }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual([])
  })
  test("a missing receivedAt counts as infinitely stale", () => {
    const entries = { ses_untimed: { goal: plainGoal() } }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual(["ses_untimed"])
  })
  test("includes a stale null-goal entry — the changed stream may have missed the arm", () => {
    const entries = { ses_null: { goal: null, receivedAt: now - STALE_LIVE_ENTRY_MS - 1 } }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual(["ses_null"])
  })
  test("leaves a fresh null-goal entry alone", () => {
    const entries = { ses_null: { goal: null, receivedAt: now - STALE_LIVE_ENTRY_MS + 1000 } }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual([])
  })
  test("the floor is configurable", () => {
    const entries = {
      ses_live: liveEntry({}, now - 5000),
      ses_null: { goal: null, receivedAt: now - 5000 },
    }
    expect(staleUnprovenSessionIDs(entries, now, 4000).sort()).toEqual(["ses_live", "ses_null"])
    expect(staleUnprovenSessionIDs(entries, now, 10_000)).toEqual([])
  })
})

describe("staleRecentlyTerminalSessionIDs", () => {
  const terminalEntry = (overrides: Partial<GoalSnapshot> = {}, receivedAt: number | undefined = now - STALE_LIVE_ENTRY_MS - 1, terminalAt: number | undefined = now - 1000) =>
    ({ goal: plainGoal({ ...overrides, status: "achieved" }), receivedAt, terminalAt })
  test("selects a stale terminal entry inside the recent-terminal window", () => {
    const entries = { ses_done: terminalEntry() }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual(["ses_done"])
  })
  test("a terminal entry past the window is never selected, however stale it looks", () => {
    const entries = { ses_done: terminalEntry({}, now - STALE_LIVE_ENTRY_MS - 1, now - RECENT_TERMINAL_WINDOW_MS - 1) }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("a fresh terminal entry (inside the cadence) is left alone", () => {
    const entries = { ses_done: terminalEntry({}, now - STALE_LIVE_ENTRY_MS + 1000, now - 1000) }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("an entry without a terminalAt stamp is never selected", () => {
    const entries = { ses_unstamped: { goal: plainGoal({ status: "achieved" }), receivedAt: now - STALE_LIVE_ENTRY_MS - 1 } }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("null entries are never selected (the unproven predicate owns them), even with a stray stamp", () => {
    const entries = {
      ses_null: { goal: null, receivedAt: now - STALE_LIVE_ENTRY_MS - 1, terminalAt: now - 1000 },
    }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("live entries are never selected, even with a stray stamp", () => {
    const entries = {
      ses_live: { goal: plainGoal({ status: "active" }), receivedAt: now - STALE_LIVE_ENTRY_MS - 1, terminalAt: now - 1000 },
    }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("the window edge is inclusive — and excludes one ms past it", () => {
    const entries = { ses_edge: terminalEntry({}, now - STALE_LIVE_ENTRY_MS - 1, now - RECENT_TERMINAL_WINDOW_MS) }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual(["ses_edge"])
  })
  test("the floor and window are configurable", () => {
    const entries = { ses_done: terminalEntry({}, now - 5000, now - 60_000) }
    expect(staleRecentlyTerminalSessionIDs(entries, now, 4000, 120_000)).toEqual(["ses_done"])
    expect(staleRecentlyTerminalSessionIDs(entries, now, 4000, 30_000)).toEqual([])
  })
})

describe("expiredTerminalSessionIDs", () => {
  const terminalEntry = (overrides: Partial<GoalSnapshot> = {}, receivedAt: number | undefined = now - 20 * 60_000, terminalAt: number | undefined = now - 11 * 60_000) =>
    ({ goal: plainGoal({ status: "achieved", ...overrides }), receivedAt, ...(terminalAt !== undefined ? { terminalAt } : {}) })

  test("a terminal entry past the window is expired", () => {
    const entries = { ses_done: terminalEntry() }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual(["ses_done"])
  })

  test("an entry inside the window is kept (it is still re-pulled until the window lapses)", () => {
    const entries = { ses_done: terminalEntry({}, now - STALE_LIVE_ENTRY_MS - 1, now - RECENT_TERMINAL_WINDOW_MS) }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual([])
  })

  test("the window edge is respected — one ms past it expires", () => {
    const entries = { ses_done: terminalEntry({}, now - 20 * 60_000, now - RECENT_TERMINAL_WINDOW_MS - 1) }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual(["ses_done"])
  })

  test("the kept (dialog) session is never expired", () => {
    const entries = { ses_done: terminalEntry() }
    expect(expiredTerminalSessionIDs(entries, now, "ses_done")).toEqual([])
  })

  test("null entries and live entries are never expired", () => {
    const entries = {
      ses_null: { goal: null, receivedAt: now - 20 * 60_000, terminalAt: now - 11 * 60_000 },
      ses_live: { goal: plainGoal({ status: "active" }), receivedAt: now - 20 * 60_000, terminalAt: now - 11 * 60_000 },
    }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual([])
  })

  test("an entry without a terminalAt stamp is never expired on a guess", () => {
    const entries = { ses_unstamped: { goal: plainGoal({ status: "achieved" }), receivedAt: now - 20 * 60_000 } }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual([])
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

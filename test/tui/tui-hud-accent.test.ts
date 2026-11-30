/**
 * Reduced-color accent mappers for the card surfaces.
 */
import { hudTheme as theme } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { stateAccentColor, borderAccentColor, verdictAccentColor, verdictEntryAccentColor, achievedAckAccentColor, fixAccentColor } from "../../src/core/ui/hud.ts"
import type { HudCardTheme } from "../../src/hud-card.tsx"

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

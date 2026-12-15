/**
 * The pill and terminal-acknowledgment glyphs under reduced color: the one footer-adjacent
 * contract that outlived the dialog footer. DialogFooter and its label tiers, button cells and
 * hints were deleted with the goal HUD (src/hud-card.tsx), so only the pure demotion behavior
 * from src/core/ui/hud.ts is pinned here.
 */
import { hudGoal as plainGoal } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { pillModel, terminalPill } from "../../src/core/ui/hud.ts"

describe("reduced-color pill glyphs", () => {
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
})

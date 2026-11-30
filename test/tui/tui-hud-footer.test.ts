/**
 * Footer button cells, tier thresholds, pin/copy labels and hint copy.
 */
import { hudGoal as plainGoal } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { footerCopyLabel, footerPinLabel, footerButtonCells, dialogFooterTier, DIALOG_FOOTER_FULL_HINT, DIALOG_FOOTER_SHORT_HINT } from "../../src/hud-card.tsx"
import { pillModel, terminalPill } from "../../src/core/ui/hud.ts"
import { GOAL_GLYPH, goalGlyph } from "../../src/core/ui/format.ts"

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

/**
 * DialogFooter at the 80-column floor and the wider label tiers.
 */
import { dialogTheme as theme, renderFrame as render } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { DialogFooter } from "../../src/hud-card.tsx"

describe("DialogFooter (80-column floor)", () => {
  const renderFooter = (width: number, pinned = false, copied = false) =>
    render(
      () => <DialogFooter theme={theme} pinned={() => pinned} copied={() => copied} onCopy={() => {}} onTogglePin={() => {}} onClear={() => {}} />,
      width,
      3,
    )

  test("at 80 cells the short hint and compact labels render unclipped", async () => {
    const frame = await renderFooter(80)
    expect(frame).toContain("up/down scroll · p pin · c copy · x older")
    expect(frame).toContain("[copy]")
    expect(frame).toContain("[pin]")
    expect(frame).toContain("[clear]")
    expect(frame).not.toContain("pgup")
    expect(frame).not.toContain("[copy condition]")
  })

  test("at 92 cells the noun labels overflow — compact labels hold the row (audit finding A1)", async () => {
    const frame = await renderFooter(92)
    expect(frame).toContain("[copy]")
    expect(frame).toContain("[pin]")
    expect(frame).toContain("[clear]")
    expect(frame).not.toContain("copy condition")
  })

  test("at 100 cells the noun labels return with the short hint", async () => {
    const frame = await renderFooter(100)
    expect(frame).toContain("[copy condition]")
    expect(frame).toContain("[pin condition]")
    expect(frame).toContain("[clear goal]")
    expect(frame).not.toContain("pgup")
  })

  test("the copy button acknowledges in-modal with ✓ copied at every width tier", async () => {
    for (const width of [80, 120]) {
      const frame = await renderFooter(width, false, true)
      expect(frame).toContain("[✓ copied]")
      expect(frame).not.toContain("[copy]")
    }
  })

  test("at 140 cells the full key hint returns, without repeating the host's Esc chord", async () => {
    const frame = await renderFooter(140)
    expect(frame).toContain("pgup/pgdn")
    expect(frame).toContain("home/end")
    expect(frame).toContain("p pin · c copy")
    expect(frame).not.toContain("esc")
    expect(frame).toContain("[copy condition]")
    expect(frame).toContain("[clear goal]")
  })

  test("a pinned goal keeps its object noun at the roomy tier; compact tiers render [unpin]", async () => {
    for (const width of [80]) {
      const frame = await renderFooter(width, true)
      expect(frame).toContain("[unpin]")
      expect(frame).not.toContain("[pin]")
      expect(frame).not.toContain("unpin condition")
    }
    for (const width of [103, 160]) {
      const frame = await renderFooter(width, true)
      expect(frame).toContain("[unpin condition]")
      expect(frame).not.toContain("[unpin]")
    }
  })
})

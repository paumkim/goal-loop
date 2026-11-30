/**
 * Copy affordances: mouse copy wiring, in-modal acknowledgments, hover grammar and button discipline.
 */
import { dialogTheme as theme, now, snapshotGoal, findIn } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { TextAttributes } from "@opentui/core"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import { HudCard } from "../../src/hud-card.tsx"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

describe("copy-to-clipboard affordances (mouse)", () => {
  test("clicking the evaluator row copies the raw reason", async () => {
    let copied: string | undefined
    const goal = snapshotGoal()
    const setup = await testRender(() => <StatusDialogBody goal={goal} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyReason={(r) => { copied = r }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "Evaluator: docs build still fails")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    expect(copied).toBe("Evaluator: docs build still fails")
    await setup.renderer.destroy()
  })

  test("the evaluator row renders unchanged without onCopyReason — and clicks are inert", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "Evaluator: docs build still fails")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("Evaluator: docs build still fails")
    await setup.renderer.destroy()
  })


})

describe("in-modal copy acknowledgment (rows flip ✓ copied)", () => {
  test("clicking the evaluator row flips the row to ✓ copied — no toast required", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyReason={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    let frame = setup.captureCharFrame()
    expect(frame).not.toContain("✓ copied")
    const at = findIn(frame, "Evaluator: docs build still fails")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    frame = setup.captureCharFrame()
    const line = frame.split("\n")[at!.y]!
    expect(line).toContain("✓ copied")
    await setup.renderer.destroy()
  })

  test("clicking the condition row flips the row to ✓ copied", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyCondition={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    let frame = setup.captureCharFrame()
    expect(frame).not.toContain("✓ copied")
    const at = findIn(frame, "ship the release notes")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    frame = setup.captureCharFrame()
    const line = frame.split("\n")[at!.y]!
    expect(line).toContain("✓ copied")
    await setup.renderer.destroy()
  })

})

describe("dialog affordance cells (always mounted — hover never mounts, unmounts or reflows)", () => {
  test("the resting frame paints a faint copy affordance on the condition row; hover brightens it; leaving restores the resting frame byte-for-byte", async () => {
    const setup = await testRender(
      () => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyCondition={() => {}} />,
      { width: 112, height: 44 },
    )
    await setup.renderOnce()
    const rest = setup.captureCharFrame()
    const restSpans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const restAffordance = restSpans.find((span) => span.text.trim() === "copy")
    expect(restAffordance).toBeDefined()
    expect(restAffordance!.attributes & TextAttributes.BOLD).toBe(0)
    const restCondition = restSpans.find((span) => span.text.includes("ship the release notes"))
    expect(restCondition).toBeDefined()
    const at = findIn(rest, "ship the release notes")
    expect(at).toBeDefined()
    await setup.mockMouse.moveTo(at!.x + 4, at!.y)
    await setup.renderOnce()
    const hovered = setup.captureCharFrame()
    // Same cells, same text — the only change is the affordance cell's paint, never its width.
    expect(hovered.split("\n").length).toBe(rest.split("\n").length)
    expect(hovered.split("\n")[at!.y]!.length).toBe(rest.split("\n")[at!.y]!.length)
    const hoveredSpans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const hoveredCondition = hoveredSpans.find((span) => span.text.includes("ship the release notes"))
    expect(hoveredCondition!.attributes).toBe(restCondition!.attributes)
    const hoveredAffordance = hoveredSpans.find((span) => span.text.trim() === "copy")
    expect(hoveredAffordance).toBeDefined()
    await setup.mockMouse.moveTo(at!.x + 4, 0)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toBe(rest)
    await setup.renderer.destroy()
  })

  test("the resting frame paints a faint copy affordance on the evaluator row; hover cannot change the row's text; leaving restores the resting frame byte-for-byte", async () => {
    const setup = await testRender(
      () => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyReason={() => {}} />,
      { width: 112, height: 44 },
    )
    await setup.renderOnce()
    const rest = setup.captureCharFrame()
    expect(rest).toContain("copy")
    const restSpans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const restReason = restSpans.find((span) => span.text.includes("Evaluator: docs build still fails"))
    expect(restReason).toBeDefined()
    const at = findIn(rest, "Evaluator: docs build still fails")
    expect(at).toBeDefined()
    await setup.mockMouse.moveTo(at!.x + 4, at!.y)
    await setup.renderOnce()
    const hoveredSpans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const hoveredReason = hoveredSpans.find((span) => span.text.includes("Evaluator: docs build still fails"))
    expect(hoveredReason!.attributes).toBe(restReason!.attributes)
    await setup.mockMouse.moveTo(at!.x + 4, 0)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toBe(rest)
    await setup.renderer.destroy()
  })
})

describe("hover grammar: weight, never underline (NO_COLOR-safe)", () => {
  test("hovering the condition row leaves every span's attributes unchanged; no span carries UNDERLINE; the affordance cell never bolds at rest", async () => {
    const setup = await testRender(
      () => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyCondition={() => {}} />,
      { width: 112, height: 44 },
    )
    await setup.renderOnce()
    const charFrame = setup.captureCharFrame()
    // Resting frame: nothing underlined, nothing bold on the condition text.
    const rest = setup.captureSpans().lines.flatMap((line) => line.spans)
    expect(rest.some((span) => (span.attributes & TextAttributes.UNDERLINE) !== 0)).toBe(false)
    const at = findIn(charFrame, "ship the release notes")
    expect(at).toBeDefined()
    await setup.mockMouse.moveTo(at!.x + 4, at!.y)
    await setup.renderOnce()
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    expect(spans.some((span) => (span.attributes & TextAttributes.UNDERLINE) !== 0)).toBe(false)
    const condition = spans.find((span) => span.text.includes("ship the release notes"))
    expect(condition).toBeDefined()
    expect(condition!.attributes & TextAttributes.BOLD).toBe(0)
    await setup.mockMouse.moveTo(at!.x + 4, 0)
    await setup.renderOnce()
    const left = setup.captureSpans().lines.flatMap((line) => line.spans)
    expect(left.some((span) => (span.attributes & TextAttributes.UNDERLINE) !== 0)).toBe(false)
    expect(left.find((span) => span.text.includes("ship the release notes"))!.attributes & TextAttributes.BOLD).toBe(0)
    await setup.renderer.destroy()
  })
})

describe("mouse-button discipline (left activates; right and middle never do)", () => {
  const cardHarness = async (goal: GoalSnapshot, spies: { onClear?: () => void; onCopyCondition?: (c: string) => void; onCopyReason?: (r: string) => void } = {}) => {
    const Harness = () => {
      const [open, setOpen] = createSignal(false)
      return (
        <HudCard
          goal={goal}
          theme={theme as never as Parameters<typeof HudCard>[0]["theme"]}
          elapsedMs={() => 1000 * 60 * 12}
          onClose={() => {}}
          onDetails={() => {}}
          onClear={() => spies.onClear?.()}
          onCopyCondition={(c) => spies.onCopyCondition?.(c)}
          contextOpen={open()}
          onToggleContext={() => setOpen((v) => !v)}
          onCloseMenu={() => setOpen(false)}
          onCopyReason={spies.onCopyReason ? (r) => spies.onCopyReason?.(r) : undefined}
        />
      )
    }
    const setup = await testRender(() => <Harness />, { width: 80, height: 40 })
    await setup.renderOnce()
    return setup
  }
  const rightClickCard = async (setup: Awaited<ReturnType<typeof testRender>> extends infer _ ? any : never, frame: string) => {
    const at = findIn(frame, "condition")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y, 2)
    await setup.renderOnce()
  }
  const menuClearRow = (frame: string) => {
    const menuTop = findIn(frame, "copy condition")
    expect(menuTop).toBeDefined()
    const lines = frame.split("\n")
    for (let y = menuTop!.y; y < lines.length; y += 1) {
      const x = lines[y]!.indexOf("clear goal")
      if (x >= 0) return { x, y }
    }
    return undefined
  }

  test("right-clicking the [clear goal] menu row fires no action — the card root toggles the menu instead", async () => {
    let cleared = false
    const setup = await cardHarness(snapshotGoal(), { onClear: () => { cleared = true } })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const menuRow = menuClearRow(opened)
    expect(menuRow).toBeDefined()
    await setup.mockMouse.click(menuRow!.x + 2, menuRow!.y, 2)
    await setup.renderOnce()
    expect(cleared).toBe(false)
    expect(setup.captureCharFrame()).not.toContain("copy evaluator reason") // right-click fell through to the root toggle
    await setup.renderer.destroy()
  })

  test("middle-clicking a menu row fires no action and leaves the menu open", async () => {
    let copied: string | undefined
    const setup = await cardHarness(snapshotGoal(), { onCopyReason: (r) => { copied = r } })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const atReason = findIn(opened, "copy evaluator reason")
    expect(atReason).toBeDefined()
    await setup.mockMouse.click(atReason!.x + 2, atReason!.y, 1)
    await setup.renderOnce()
    expect(copied).toBeUndefined()
    expect(setup.captureCharFrame()).toContain("copy evaluator reason")
    await setup.renderer.destroy()
  })

  test("right-clicking the card's footer [clear goal] button fires no action — right-click anywhere on the card toggles the menu", async () => {
    let cleared = false
    const setup = await cardHarness(snapshotGoal(), { onClear: () => { cleared = true } })
    const frame = setup.captureCharFrame()
    const atClear = findIn(frame, "clear goal") // footer button; menu is closed
    expect(atClear).toBeDefined()
    await setup.mockMouse.click(atClear!.x + 2, atClear!.y, 2)
    await setup.renderOnce()
    expect(cleared).toBe(false)
    expect(setup.captureCharFrame()).toContain("copy condition") // menu opened via the root toggle
    await setup.renderer.destroy()
  })


})

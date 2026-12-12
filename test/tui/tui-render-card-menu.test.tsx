/**
 * HudCard right-click context menu: rows, doors and inert wiring.
 */
import { dialogTheme as theme, snapshotGoal, findIn } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { HudCard } from "../../src/hud-card.tsx"
import { contextMenuRows } from "../../src/core/ui/hud.ts"
import type { ContextMenuRow } from "../../src/core/ui/hud.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

describe("HUD card context menu (right-click)", () => {
  interface MenuSpies {
    onClear?: () => void
    onCopyCondition?: (condition: string) => void
    onCopyReason?: (reason: string) => void
    onCopyDossier?: () => void
    onSaveDossier?: () => void
    onDetails?: () => void
    onCloseMenu?: () => void
    onToggleContext?: () => void
  }

  const captureConsoleError = () => {
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    return {
      logged,
      restore: () => { console.error = original },
      countFor: (text: string) => logged.filter((args) => String(args[0]).includes(text)).length,
    }
  }

  const renderCardHarness = async (goal: GoalSnapshot, spies: MenuSpies = {}, menuRows?: () => readonly ContextMenuRow[]) => {
    const Harness = () => {
      const [open, setOpen] = createSignal(false)
      return (
        <HudCard
          goal={goal}
          theme={theme}
          elapsedMs={() => 1000 * 60 * 12}
          onClose={() => {}}
          onDetails={() => spies.onDetails?.()}
          onClear={() => spies.onClear?.()}
          onCopyCondition={(c) => spies.onCopyCondition?.(c)}
          contextOpen={open()}
          onToggleContext={() => { if (spies.onToggleContext) spies.onToggleContext(); else setOpen((v) => !v) }}
          onCloseMenu={() => { if (spies.onCloseMenu) spies.onCloseMenu(); else setOpen(false) }}
          onCopyReason={spies.onCopyReason ? (r) => spies.onCopyReason?.(r) : undefined}
          onCopyDossier={spies.onCopyDossier ? () => spies.onCopyDossier?.() : undefined}
          onSaveDossier={spies.onSaveDossier ? () => spies.onSaveDossier?.() : undefined}
          menuRows={menuRows}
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

  test("right-click on the card toggles the menu; all five rows render, fixed in position", async () => {
    const setup = await renderCardHarness(snapshotGoal(), { onCopyReason: () => {} })
    const closed = setup.captureCharFrame()
    expect(closed).not.toContain("copy evaluator reason")
    await rightClickCard(setup, closed)
    const opened = setup.captureCharFrame()
    expect(opened).toContain("menu")
    expect(opened).toContain("copy condition")
    expect(opened).toContain("copy evaluator reason")
    expect(opened).toContain("copy dossier")
    expect(opened).toContain("save dossier file")
    expect(opened).toContain("clear goal")
    await rightClickCard(setup, opened)
    expect(setup.captureCharFrame()).not.toContain("copy evaluator reason")
    await setup.renderer.destroy()
  })

  test("copy evaluator reason copies the raw reason and closes the menu", async () => {
    let copied: string | undefined
    const setup = await renderCardHarness(snapshotGoal(), { onCopyReason: (r) => { copied = r } })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const at = findIn(opened, "copy evaluator reason")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(copied).toBe("Evaluator: docs build still fails")
    expect(setup.captureCharFrame()).not.toContain("copy evaluator reason")
    await setup.renderer.destroy()
  })


  test("copy dossier fires the dossier door and closes the menu", async () => {
    let copied = 0
    const setup = await renderCardHarness(snapshotGoal(), { onCopyDossier: () => { copied += 1 }, onSaveDossier: () => {} })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const at = findIn(opened, "copy dossier")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(copied).toBe(1)
    expect(setup.captureCharFrame()).not.toContain("copy dossier")
    await setup.renderer.destroy()
  })

  test("save dossier file fires the file door and closes the menu", async () => {
    let saved = 0
    const setup = await renderCardHarness(snapshotGoal(), { onCopyDossier: () => {}, onSaveDossier: () => { saved += 1 } })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const at = findIn(opened, "save dossier file")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(saved).toBe(1)
    expect(setup.captureCharFrame()).not.toContain("save dossier file")
    await setup.renderer.destroy()
  })

  test("dossier rows stay inert unless the host wires both doors — a half-wired host traps nobody", async () => {
    let copied = 0
    let saved = 0
    const setup = await renderCardHarness(snapshotGoal(), { onCopyDossier: () => { copied += 1 } }) // save door unwired
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const copyAt = findIn(opened, "copy dossier")
    const saveAt = findIn(opened, "save dossier file")
    expect(copyAt).toBeDefined()
    expect(saveAt).toBeDefined()
    await setup.mockMouse.click(copyAt!.x + 2, copyAt!.y)
    await setup.mockMouse.click(saveAt!.x + 2, saveAt!.y)
    await setup.renderOnce()
    expect(copied).toBe(0)
    expect(saved).toBe(0)
    expect(setup.captureCharFrame()).toContain("save dossier file") // the menu stays open; nothing fired
    await setup.renderer.destroy()
  })

  test("copy condition copies through the same wiring as the condition row", async () => {
    let copied: string | undefined
    const setup = await renderCardHarness(snapshotGoal(), { onCopyCondition: (c) => { copied = c }, onCopyReason: () => {} })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const at = findIn(setup.captureCharFrame(), "copy condition")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(copied).toBe("ship the release notes")
    await setup.renderer.destroy()
  })

  test("one row source: rows the host declares win over the card's own wiring probe — mouse and keyboard cannot diverge", async () => {
    // The card used to compute the enabled predicates itself while the keyboard arm computed its own from
    // the goal data alone. A host that declares the rows (the TUI mount does) must paint exactly those rows:
    // here the dossier callback IS wired, but the declared rows say that row is inert, and inert wins.
    let copied = 0
    const setup = await renderCardHarness(snapshotGoal(), { onCopyDossier: () => { copied += 1 }, onSaveDossier: () => {} }, () =>
      contextMenuRows({ hasReason: false, hasDossier: false }),
    )
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const at = findIn(opened, "copy dossier")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(copied).toBe(0) // the declared row is disabled; the wiring probe never gets a vote
    expect(setup.captureCharFrame()).toContain("copy dossier") // the menu stays open; nothing fired
    await setup.renderer.destroy()
  })

  test("the clear goal row fires onClear and closes the menu", async () => {
    let cleared = false
    const setup = await renderCardHarness(snapshotGoal(), { onClear: () => { cleared = true } })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    // the [clear goal] button shares the label; target the menu row below the menu gutter instead
    const menuTop = findIn(opened, "copy condition")
    expect(menuTop).toBeDefined()
    const lines = opened.split("\n")
    let menuRow: { x: number; y: number } | undefined
    for (let y = menuTop!.y; y < lines.length && !menuRow; y += 1) {
      const x = lines[y]!.indexOf("clear goal")
      if (x >= 0) menuRow = { x, y }
    }
    expect(menuRow).toBeDefined()
    await setup.mockMouse.click(menuRow!.x + 2, menuRow!.y)
    await setup.renderOnce()
    expect(cleared).toBe(true)
    expect(setup.captureCharFrame()).not.toContain("copy evaluator reason")
    await setup.renderer.destroy()
  })

  test("inert rows: absent reason renders its row faint and inert; no callback disables it too", async () => {
    let copied: string | undefined
    const noReason = snapshotGoal({ reason: undefined })
    const setup = await renderCardHarness(noReason, { onCopyReason: (r) => { copied = r } })
    const frame = setup.captureCharFrame()
    await rightClickCard(setup, frame)
    const opened = setup.captureCharFrame()
    const atReason = findIn(opened, "copy evaluator reason")
    expect(atReason).toBeDefined()
    await setup.mockMouse.click(atReason!.x + 2, atReason!.y)
    await setup.renderOnce()
    expect(copied).toBeUndefined()
    expect(setup.captureCharFrame()).toContain("copy evaluator reason") // stays open, nothing fired
    await setup.renderer.destroy()
    // reason present but host did not wire onCopyReason -> still inert
    copied = undefined
    const setup2 = await renderCardHarness(snapshotGoal())
    const frame2 = setup2.captureCharFrame()
    await rightClickCard(setup2, frame2)
    const at2 = findIn(setup2.captureCharFrame(), "copy evaluator reason")
    expect(at2).toBeDefined()
    await setup2.mockMouse.click(at2!.x + 2, at2!.y)
    await setup2.renderOnce()
    expect(copied).toBeUndefined()
    await setup2.renderer.destroy()
  })

  test("a throwing details button logs hud button failed and the card survives", async () => {
    const captured = captureConsoleError()
    const setup = await renderCardHarness(snapshotGoal(), { onDetails: () => { throw new Error("dialog host gone") } })
    try {
      const at = findIn(setup.captureCharFrame(), "details")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x + 2, at!.y)
      await setup.renderOnce()
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(captured.countFor("goal-loop: hud button failed")).toBe(1)
    expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "dialog host gone")).toBe(true)
  })

  test("a throwing menu-row action logs hud menu row failed", async () => {
    const captured = captureConsoleError()
    const setup = await renderCardHarness(snapshotGoal(), { onCopyReason: () => { throw new Error("clipboard gone") } })
    try {
      await rightClickCard(setup, setup.captureCharFrame())
      const at = findIn(setup.captureCharFrame(), "copy evaluator reason")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x + 2, at!.y)
      await setup.renderOnce()
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(captured.countFor("goal-loop: hud menu row failed")).toBe(1)
    expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "clipboard gone")).toBe(true)
  })

  test("a throwing condition copy logs hud copy condition failed", async () => {
    const captured = captureConsoleError()
    const setup = await renderCardHarness(snapshotGoal(), { onCopyCondition: () => { throw new Error("clipboard blocked") } })
    try {
      const at = findIn(setup.captureCharFrame(), "condition")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x + 2, at!.y)
      await setup.renderOnce()
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(captured.countFor("goal-loop: hud copy condition failed")).toBe(1)
  })

  test("a throwing why-row copy logs hud copy reason failed and does not ack", async () => {
    const captured = captureConsoleError()
    const setup = await renderCardHarness(snapshotGoal(), { onCopyReason: () => { throw new Error("clipboard blocked") } })
    let frame = ""
    try {
      const at = findIn(setup.captureCharFrame(), "docs build still fails")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x + 2, at!.y)
      await setup.renderOnce()
      frame = setup.captureCharFrame()
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(frame).not.toContain("✓ copied")
    expect(captured.countFor("goal-loop: hud copy reason failed")).toBe(1)
    expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "clipboard blocked")).toBe(true)
  })

  test("a throwing menu collapse after a successful action logs hud menu collapse failed", async () => {
    const captured = captureConsoleError()
    const setup = await renderCardHarness(snapshotGoal(), {
      onCopyCondition: () => {},
      onCloseMenu: () => { throw new Error("menu state gone") },
    })
    try {
      await rightClickCard(setup, setup.captureCharFrame())
      const at = findIn(setup.captureCharFrame(), "copy condition")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x + 2, at!.y)
      await setup.renderOnce()
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(captured.countFor("goal-loop: hud menu collapse failed")).toBe(1)
    // the row action itself succeeded, so no menu-row failure may be logged for it
    expect(captured.countFor("hud menu row failed")).toBe(0)
  })

  test("a throwing context toggle on right-click logs hud context toggle failed", async () => {
    const captured = captureConsoleError()
    const setup = await renderCardHarness(snapshotGoal(), { onToggleContext: () => { throw new Error("menu state gone") } })
    try {
      await rightClickCard(setup, setup.captureCharFrame())
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(captured.countFor("goal-loop: hud context toggle failed")).toBe(1)
  })
})

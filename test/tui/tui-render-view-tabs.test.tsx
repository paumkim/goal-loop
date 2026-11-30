/**
 * View tabs (overview/ledger) and the in-screen dossier tab.
 */
import { dialogTheme as theme, now, spend, snapshotGoal, findIn } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { StatusDialogBody } from "../../src/status-dialog.tsx"

describe("view tabs (overview · ledger)", () => {
  test("clicking the ledger tab focuses the history — the overview rows drop, the rail stays; clicking back restores everything", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const overview = setup.captureCharFrame()
    expect(overview).toContain("ship the release notes")
    expect(overview).toContain("history")
    const at = findIn(overview, "ledger")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x, at!.y)
    await setup.renderOnce()
    const focused = setup.captureCharFrame()
    expect(focused).not.toContain("ship the release notes") // the condition rides the overview
    expect(focused).not.toContain("spend") // the spend row rides the overview
    expect(focused).toContain("history") // the verdict trail stays — it is the point of the view
    expect(focused).toContain("4 turns") // the state row stays — the armed line never leaves
    const back = findIn(focused, "overview")
    await setup.mockMouse.click(back!.x, back!.y)
    await setup.renderOnce()
    const restored = setup.captureCharFrame()
    expect(restored).toContain("ship the release notes")
    expect(restored).toContain("spend")
    await setup.renderer.destroy()
  })

  test("right click on a tab is inert — the view never flips on the power button", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "ledger")
    await setup.mockMouse.click(at!.x, at!.y, 2)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("ship the release notes") // still the overview
    await setup.renderer.destroy()
  })

  test("clicking a tab with the host wiring flips the controlled view — the strip and the t chord ride one signal", async () => {
    const state = { view: "overview" as "overview" | "ledger" | "dossier" }
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => state.view} onViewChange={(v) => { state.view = v }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "ledger")
    await setup.mockMouse.click(at!.x, at!.y)
    expect(state.view).toBe("ledger")
    await setup.mockMouse.click(findIn(setup.captureCharFrame(), "overview")!.x, findIn(setup.captureCharFrame(), "overview")!.y)
    expect(state.view).toBe("overview")
    await setup.renderer.destroy()
  })

  test("the strip switches under mono too — the words are the contract, the hue was never it", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono={true} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "ledger")
    await setup.mockMouse.click(at!.x, at!.y)
    await setup.renderOnce()
    const focused = setup.captureCharFrame()
    expect(focused).not.toContain("ship the release notes")
    expect(focused).toContain("history")
    await setup.renderer.destroy()
  })

  test("a fresh loop with no host wiring flips to an empty ledger without throwing — the strip is chrome, not a command", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal({ history: [], turns: 0 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 30} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const at = findIn(setup.captureCharFrame(), "ledger")
    await setup.mockMouse.click(at!.x, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("0 turns") // the armed line never leaves
    await setup.renderer.destroy()
  })
})

describe("dossier tab (the whole record, in-screen — mouse-first)", () => {
  const dossierAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "dossier")
  const copyRowAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "the whole record as markdown")

  test("clicking the dossier tab drops the dashboard rows, keeps the armed line, and paints the document — the record, not chrome", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const overview = setup.captureCharFrame()
    expect(overview).toContain("ship the release notes")
    expect(overview).toContain("spend")
    const at = dossierAt(overview)
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x, at!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("ship the release notes") // the document quotes the record's condition
    expect(frame).toContain("Goal dossier") // the document's title
    expect(frame).toContain("Verdict trail (") // the verdict ledger section
    expect(frame).toContain("4 turns") // the armed line never leaves
    expect(frame).toContain("the whole record as markdown") // the copy row
    await setup.renderer.destroy()
  })
  test("a verdict-table row wider than the pane wraps instead of clipping — the record keeps its right edge", async () => {
    // A wide row (4-digit turn + 'impossible' + 4-digit tools + short sha + four-figure spend) is wider than a
    // narrow host. nowrap clipped its right edge silently; the table row must wrap like every other dossier line.
    const goal = snapshotGoal({
      turns: 1,
      history: [{ turn: 123456789, verdict: "impossible", reason: "no evidence", at: now, toolCalls: 987654321, sha: "abcdef1234", spend: { ...spend, cost: 123456789.12 } }],
    })
    const setup = await testRender(() => <StatusDialogBody goal={goal} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 60, height: 60 })
    await setup.renderOnce()
    const at = dossierAt(setup.captureCharFrame())
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x, at!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("$123456789.12") // the spend cell (the row's right edge) survives the wrap
    await setup.renderer.destroy()
  })

  test("clicking the copy row copies the whole record as markdown — one click, the same bytes goal.dossier.copy writes", async () => {
    const copied: string[] = []
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={(doc) => copied.push(doc)} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const row = copyRowAt(frame)
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(copied.length).toBe(1)
    expect(copied[0]).toContain("# Goal dossier")
    expect(copied[0]).toContain("ship the release notes")
    expect(copied[0]).toContain("## Status")
    expect(copied[0]).toContain("## Verdict trail (")
    expect(setup.captureCharFrame()).toContain("✓ copied") // the in-modal acknowledgment, same grammar as the other rows
    await setup.renderer.destroy()
  })

  test("clicking the save row exports through the host — one click, the optimistic `✓ saved` acknowledgment", async () => {
    let saved = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={() => {}} onSaveDossier={() => { saved += 1 }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const rowAt = findIn(setup.captureCharFrame(), "the whole record as a file")
    expect(rowAt).toBeDefined()
    await setup.mockMouse.click(rowAt!.x, rowAt!.y)
    await setup.renderOnce()
    expect(saved).toBe(1)
    expect(setup.captureCharFrame()).toContain("✓ saved") // the in-modal acknowledgment, the save row's own verb
    await setup.renderer.destroy()
  })

  test("right click on the save row is inert — no export on the power button", async () => {
    let saved = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSaveDossier={() => { saved += 1 }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const rowAt = findIn(setup.captureCharFrame(), "the whole record as a file")
    expect(rowAt).toBeDefined()
    await setup.mockMouse.click(rowAt!.x, rowAt!.y, 2)
    await setup.renderOnce()
    expect(saved).toBe(0)
    await setup.renderer.destroy()
  })

  test("the save row does not paint when the host leaves it unwired — the document renders exactly as before", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("the whole record as markdown")
    expect(frame).not.toContain("the whole record as a file")
    await setup.renderer.destroy()
  })

  test("mono keeps the save row's words — weight carries the acknowledgment, hue never did", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono={true} onSaveDossier={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("the whole record as a file")
    await setup.renderer.destroy()
  })

  test("right click on the dossier tab is inert — the view never flips on the power button", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = dossierAt(frame)
    await setup.mockMouse.click(at!.x, at!.y, 2)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("spend") // still the overview
    await setup.renderer.destroy()
  })

  test("clicking back from dossier to overview restores the dashboard — the strip is a round trip", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("Goal dossier")
    const back = findIn(setup.captureCharFrame(), "overview")
    await setup.mockMouse.click(back!.x, back!.y)
    await setup.renderOnce()
    const restored = setup.captureCharFrame()
    expect(restored).toContain("spend")
    expect(restored).toContain("ship the release notes")
    await setup.renderer.destroy()
  })

  test("the strip switches under mono too — weight carries the words, hue was never the contract", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono={true} onCopyDossier={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Goal dossier")
    expect(frame).toContain("the whole record as markdown")
    await setup.renderer.destroy()
  })

  test("the strip's round trip on a controlled signal repaints between all three views (the signal the t chord drives on the host)", async () => {
    const [view, setView] = createSignal<"overview" | "ledger" | "dossier">("overview")
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={view} onViewChange={(v) => setView(v)} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(findIn(setup.captureCharFrame(), "dossier")!.x, findIn(setup.captureCharFrame(), "dossier")!.y)
    expect(view()).toBe("dossier")
    expect(setup.captureCharFrame()).toContain("Goal dossier")
    await setup.mockMouse.click(findIn(setup.captureCharFrame(), "ledger")!.x, findIn(setup.captureCharFrame(), "ledger")!.y)
    expect(view()).toBe("ledger")
    expect(setup.captureCharFrame()).toContain("history")
    expect(setup.captureCharFrame()).not.toContain("Goal dossier")
    await setup.renderer.destroy()
  })
})

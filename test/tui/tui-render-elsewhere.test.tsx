/**
 * The elsewhere block for other sessions holding live goals.
 */
import { dialogTheme as theme, now, snapshotGoal, renderFrame as render, findIn } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import type { ScrollBoxRenderable } from "@opentui/core"

describe("elsewhere block (other sessions holding live goals)", () => {
  const foreign = [
    snapshotGoal({ sessionID: "ses_1111111111", id: "goal_f1", condition: "ship the deploy pipeline before friday" }),
    snapshotGoal({ sessionID: "ses_2222222222", id: "goal_f2", condition: "audit the whole tui surface", status: "paused", pauseCause: "cap" }),
  ]
  const slugs: Record<string, string> = { ses_1111111111: "brisk-falcon", ses_2222222222: "quiet-otter" }
  const sessionLabel = (id: string): string => slugs[id] ?? id

  test("paints one read-only row per other live session, own session and terminal goals excluded", async () => {
    const own = snapshotGoal() // sessionID ses_test — the dialog's own session
    const achieved = snapshotGoal({ sessionID: "ses_3333333333", id: "goal_f3", status: "achieved" })
    const frame = await render(() => (
      <StatusDialogBody goal={own} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyReason={() => {}} others={[own, achieved, ...foreign]} sessionLabel={sessionLabel} />
    ))
    expect(frame).toContain("elsewhere")
    expect(frame).toContain("2 other sessions holding live goals")
    expect(frame).toContain("brisk-falcon")
    expect(frame).toContain("quiet-otter")
    expect(frame).toContain("paused") // the foreign session shows its state
    expect(frame).toContain("ship the deploy pipeline") // whitespace-collapsed condition prefix
    expect(frame).toContain("audit the whole tui surface")
    expect(frame).not.toContain("ses_1111111111") // slug resolves; raw ids never paint
    expect(frame).not.toContain("ses_2222222222")
    expect(frame).not.toContain("ses_3333333333") // achieved is terminal, never listed
  })

  test("the elsewhere fold expands past the four-row chord cap on click, and folds back — the hidden sessions are never trapped behind a silent cap", async () => {
    // Six live foreign goals — the overflow case: two rows live behind the fold.
    const slugs6: Record<string, string> = { ses_1111111111: "brisk-falcon", ses_2222222222: "quiet-otter", ses_4444444444: "shy-heron", ses_5555555555: "grand-oyster", ses_6666666666: "still-bison", ses_7777777777: "ember-crab" }
    const sessionLabel6 = (id: string): string => slugs6[id] ?? id
    const six = [
      ...foreign,
      snapshotGoal({ sessionID: "ses_4444444444", id: "goal_f4", condition: "map the snapshot states" }),
      snapshotGoal({ sessionID: "ses_5555555555", id: "goal_f5", condition: "harden the 80 column floor" }),
      snapshotGoal({ sessionID: "ses_6666666666", id: "goal_f6", condition: "wheel pin on the dialog" }),
      snapshotGoal({ sessionID: "ses_7777777777", id: "goal_f7", condition: "fold affordance coverage" }),
    ]
    const [expanded, setExpanded] = createSignal(false)
    const render6 = () => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={six} sessionLabel={sessionLabel6} expandedOthers={() => expanded()} onToggleExpandedOthers={() => setExpanded((v) => !v)} />
    )
    const setup = await testRender(render6, { width: 112, height: 44 })
    await setup.renderOnce()
    const collapsed = setup.captureCharFrame()
    expect(collapsed).toContain("+2 more")
    expect(collapsed).toContain("shy-heron")
    expect(collapsed).not.toContain("still-bison")
    expect(collapsed).not.toContain("ember-crab")
    expect(collapsed).not.toContain("fold to 4")
    const foldAt = findIn(collapsed, "+2 more")
    expect(foldAt).toBeDefined()
    await setup.mockMouse.click(foldAt!.x + 1, foldAt!.y)
    await setup.renderOnce()
    const opened = setup.captureCharFrame()
    for (const slug of ["shy-heron", "grand-oyster", "still-bison", "ember-crab"]) expect(opened).toContain(slug)
    expect(opened).toContain("fold to 4")
    expect(opened).not.toContain("+2 more")
    const foldBack = findIn(opened, "fold to 4")
    expect(foldBack).toBeDefined()
    await setup.mockMouse.click(foldBack!.x + 1, foldBack!.y)
    await setup.renderOnce()
    const refolded = setup.captureCharFrame()
    expect(refolded).toContain("+2 more")
    expect(refolded).not.toContain("still-bison")
    expect(refolded).not.toContain("ember-crab")
    await setup.renderer.destroy()
  })

  test("the elsewhere fold works without host wiring (local state) — click expands, click folds", async () => {
    const slugs = { ses_1111111111: "brisk-falcon", ses_2222222222: "quiet-otter", ses_4444444444: "shy-heron", ses_5555555555: "grand-oyster", ses_6666666666: "still-bison" }
    const label = (id: string): string => slugs[id as keyof typeof slugs] ?? id
    const five = [
      ...foreign,
      snapshotGoal({ sessionID: "ses_4444444444", id: "goal_f4", condition: "local fold alpha" }),
      snapshotGoal({ sessionID: "ses_5555555555", id: "goal_f5", condition: "local fold beta" }),
      snapshotGoal({ sessionID: "ses_6666666666", id: "goal_f6", condition: "local fold gamma" }),
    ]
    const setup = await testRender(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={five} sessionLabel={label} />
    ), { width: 112, height: 44 })
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("+1 more")
    const at = findIn(setup.captureCharFrame(), "+1 more")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 1, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("still-bison")
    expect(setup.captureCharFrame()).toContain("fold to 4")
    await setup.renderer.destroy()
  })

  test("the dialog's scrollbox scrolls under the mouse wheel at real coordinates — the mechanism the dialog's content depends on (pin on opentui's ScrollBox.onMouseEvent)", async () => {
    let sb: ScrollBoxRenderable | undefined
    const content = Array.from({ length: 60 }, (_, i) => `rail row ${String(i + 1).padStart(2, "0")} · verdict trail`).join("\n")
    const setup = await testRender(() => (
      <scrollbox ref={(el) => { sb = el }} scrollX={false} height={8} width={48} contentOptions={{ minHeight: 0 }}>
        <text wrapMode="none">{content}</text>
      </scrollbox>
    ), { width: 48, height: 10 })
    await setup.renderOnce()
    expect(sb).toBeDefined()
    const before = sb!.scrollTop
    await setup.mockMouse.scroll(6, 2, "down")
    await setup.renderOnce()
    const afterDown = sb!.scrollTop
    expect(afterDown).toBeGreaterThan(before)
    await setup.mockMouse.scroll(6, 2, "up")
    await setup.renderOnce()
    expect(sb!.scrollTop).toBeLessThan(afterDown)
    await setup.renderer.destroy()
  })

  test("with the jump route wired, elsewhere rows paint a faint digit gutter (the chord to press); unwired rows paint no digit", async () => {
    const wired = await testRender(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={foreign} sessionLabel={sessionLabel} onViewTranscript={() => {}} />
    ), { width: 112, height: 44 })
    await wired.renderOnce()
    const wiredFrame = wired.captureCharFrame()
    const wiredRow1 = wiredFrame.split("\n").find((line) => line.includes("brisk-falcon"))
    const wiredRow2 = wiredFrame.split("\n").find((line) => line.includes("quiet-otter"))
    expect(wiredRow1).toBeDefined()
    expect(wiredRow2).toBeDefined()
    expect(wiredRow1!.trimStart().startsWith("1")).toBe(true)
    expect(wiredRow2!.trimStart().startsWith("2")).toBe(true)
    await wired.renderer.destroy()
    const plain = await testRender(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={foreign} sessionLabel={sessionLabel} />
    ), { width: 112, height: 44 })
    await plain.renderOnce()
    const plainFrame = plain.captureCharFrame()
    const plainRow1 = plainFrame.split("\n").find((line) => line.includes("brisk-falcon"))
    expect(plainRow1).toBeDefined()
    expect(plainRow1!.trimStart().startsWith("1")).toBe(false)
    expect(plainRow1!.trimStart().startsWith("2")).toBe(false)
    await plain.renderer.destroy()
  })

  test("a left-click on an elsewhere row asks the host to open that session's transcript route", async () => {
    const jumps: string[] = []
    const setup = await testRender(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={foreign} sessionLabel={sessionLabel} onViewTranscript={(id) => { jumps.push(id) }} />), { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "brisk-falcon")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(jumps).toEqual(["ses_1111111111"])
    // the second other session lands on its own row — the jump carries that id, never the own session
    const at2 = findIn(setup.captureCharFrame(), "quiet-otter")
    expect(at2).toBeDefined()
    await setup.mockMouse.click(at2!.x + 2, at2!.y)
    await setup.renderOnce()
    expect(jumps).toEqual(["ses_1111111111", "ses_2222222222"])
    await setup.renderer.destroy()
  })

  test("right-click an elsewhere row and nothing jumps", async () => {
    const jumps: string[] = []
    const setup = await testRender(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={foreign} sessionLabel={sessionLabel} onViewTranscript={(id) => { jumps.push(id) }} />), { width: 112, height: 44 })
    await setup.renderOnce()
    const at = findIn(setup.captureCharFrame(), "brisk-falcon")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y, 2)
    await setup.renderOnce()
    expect(jumps).toEqual([])
    await setup.renderer.destroy()
  })

  test("singular noun for exactly one other live session", async () => {
    const frame = await render(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={[foreign[0]!]} sessionLabel={sessionLabel} />
    ))
    expect(frame).toContain("1 other session holding live goals")
    expect(frame).toContain("brisk-falcon")
    expect(frame).not.toContain("quiet-otter")
  })

  test("omits the block entirely when no other session holds a live goal", async () => {
    const empty = await render(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={[]} sessionLabel={sessionLabel} />
    ))
    expect(empty).not.toContain("elsewhere")
    const absent = await render(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />
    ))
    expect(absent).not.toContain("elsewhere")
  })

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

  test("a throwing fold toggle logs toggle elsewhere failed instead of a dead click", async () => {
    const captured = captureConsoleError()
    const six = [
      ...foreign,
      snapshotGoal({ sessionID: "ses_4444444444", id: "goal_f4", condition: "map the snapshot states" }),
      snapshotGoal({ sessionID: "ses_5555555555", id: "goal_f5", condition: "harden the 80 column floor" }),
      snapshotGoal({ sessionID: "ses_6666666666", id: "goal_f6", condition: "wheel pin on the dialog" }),
      snapshotGoal({ sessionID: "ses_7777777777", id: "goal_f7", condition: "fold affordance coverage" }),
    ]
    const [expanded] = createSignal(false)
    const setup = await testRender(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={six} sessionLabel={sessionLabel} expandedOthers={() => expanded()} onToggleExpandedOthers={() => { throw new Error("fold host gone") }} />
    ), { width: 112, height: 44 })
    try {
      await setup.renderOnce()
      const foldAt = findIn(setup.captureCharFrame(), "+2 more")
      expect(foldAt).toBeDefined()
      await setup.mockMouse.click(foldAt!.x + 1, foldAt!.y)
      await setup.renderOnce()
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(captured.countFor("goal-loop: toggle elsewhere failed")).toBe(1)
    expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "fold host gone")).toBe(true)
  })

  test("a throwing transcript jump logs open elsewhere transcript failed", async () => {
    const captured = captureConsoleError()
    const setup = await testRender(() => (
      <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} others={foreign} sessionLabel={sessionLabel} onViewTranscript={() => { throw new Error("router gone") }} />), { width: 112, height: 44 })
    try {
      await setup.renderOnce()
      const at = findIn(setup.captureCharFrame(), "brisk-falcon")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x + 2, at!.y)
      await setup.renderOnce()
    } finally {
      await setup.renderer.destroy()
      captured.restore()
    }
    expect(captured.countFor("goal-loop: open elsewhere transcript failed")).toBe(1)
    expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "router gone")).toBe(true)
  })

  test("pile-up: elsewhere columns align across rows with mixed session/state widths", async () => {
    const many = [
      snapshotGoal({ sessionID: "ses_a", id: "goal_a", condition: "alpha goal condition text" }),
      snapshotGoal({ sessionID: "ses_bb", id: "goal_b", condition: "beta goal condition text", status: "active" }),
      snapshotGoal({ sessionID: "ses_ccc", id: "goal_c", condition: "gamma goal condition text" }),
      snapshotGoal({ sessionID: "ses_dddd", id: "goal_d", condition: "delta goal condition text", status: "paused", pauseCause: "cap" }),
      snapshotGoal({ sessionID: "ses_eeeee", id: "goal_e", condition: "epsilon goal condition text" }),
    ]
    const labels: Record<string, string> = { ses_a: "a", ses_bb: "bee", ses_ccc: "cee", ses_dddd: "deedee", ses_eeeee: "ee" }
    const frame = await render(() => (
      <StatusDialogBody
        goal={snapshotGoal()}
        fallback="fb"
        theme={theme}
        elapsedMs={() => 1000 * 60 * 12}
        nowMs={() => now}
        others={many}
        sessionLabel={(id) => labels[id] ?? id}
        onViewTranscript={() => {}}
        expandedOthers={() => true}
      />
    ), 112, 44)
    expect(frame).toContain("elsewhere")
    const lines = frame.split("\n")
    const row = (marker: string) => lines.find((line) => line.includes(marker))
    const a = row("alpha goal condition text")
    const b = row("beta goal condition text")
    const c = row("gamma goal condition text")
    const d = row("delta goal condition text")
    expect(a).toBeDefined()
    expect(b).toBeDefined()
    expect(c).toBeDefined()
    expect(d).toBeDefined()
    // Fixed session/state columns keep the condition column start aligned across rows.
    expect(a!.indexOf("alpha goal condition text")).toBe(b!.indexOf("beta goal condition text"))
    expect(a!.indexOf("alpha goal condition text")).toBe(c!.indexOf("gamma goal condition text"))
    expect(a!.indexOf("alpha goal condition text")).toBe(d!.indexOf("delta goal condition text"))
    // The transcript affordance rides the same right-edge column in every row.
    expect(a!.indexOf("→ transcript")).toBe(b!.indexOf("→ transcript"))
    expect(a!.indexOf("→ transcript")).toBe(d!.indexOf("→ transcript"))
  })
})

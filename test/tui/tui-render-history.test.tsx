/**
 * History block, the inline why ledger, and the verdict-trail copy control (src/tui-history.tsx).
 */
import { dialogTheme as theme, now, verdicts, snapshotGoal, plainGoal, renderFrame as render, findIn } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { HistoryBlock } from "../../src/tui-history.tsx"
import type { GoalSnapshot, VerdictEntry } from "../../src/core/foundation/types.ts"

describe("HistoryBlock", () => {
  test("renders last verdict, counts and trail for a non-looped goal", async () => {
    const frame = await render(() => <HistoryBlock goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 41} />)
    expect(frame).toContain("history")
    expect(frame).toContain("last not met (turn 5)")
    expect(frame).toContain("3 met · 2 not_met")
    expect(frame).toContain("trail")
  })

  test("fresh goal degrades to 'no verdicts yet' plus elapsed", async () => {
    const frame = await render(() => <HistoryBlock goal={plainGoal({ history: [], turns: 0 })} theme={theme} elapsedMs={() => 1000 * 60 * 2} />)
    expect(frame).toContain("no verdicts yet")
    expect(frame).toContain("elapsed")
  })
})

describe("HistoryBlock edge paths", () => {
  test("impossible verdicts surface in the counts line", async () => {
    const frame = await render(() => <HistoryBlock goal={plainGoal({ history: verdicts(["met", "not_met", "impossible"]), turns: 3 })} theme={theme} elapsedMs={() => 1000 * 60 * 41} />)
    expect(frame).toContain("1 impossible")
    expect(frame).toContain("⊘")
  })

  test("a trailing streak renders the streak suffix in the last-verdict line", async () => {
    const frame = await render(() => <HistoryBlock goal={plainGoal({ history: verdicts(["not_met", "met", "met"]), turns: 3 })} theme={theme} elapsedMs={() => 1000 * 60 * 41} />)
    expect(frame).toContain("2x met in a row")
  })
})

describe("why ledger (the evaluator's most recent reasons, inline)", () => {
  test("reasons wrap across the full content width, not a narrow far-right column", async () => {
    // The old inline layout pinned the reason to a column sized by the widest furniture cell, so a long
    // reason wrapped in the right half of the dialog and left a blank slab under the metadata.
    const longReason = "read-only reconnaissance".repeat(9)
    const goal = ledgerGoal([{ turn: 1, verdict: "not_met", reason: longReason, at: now - 1000 * 60 * 22, sha: "abe56b31f0c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6" }])
    const setup = await testRender(() => <HistoryBlock goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 25} nowMs={() => now} onCopyReason={() => {}} />, { width: 112, height: 40 })
    await setup.renderOnce()
    const lines = setup.captureCharFrame().split("\n")
    const furniture = lines.find((line) => line.includes("not met · turn 1"))!
    const reasonLines = lines.filter((line) => line.includes("read-only reconnaissance"))
    expect(furniture).not.toContain("read-only reconnaissance") // metadata and payload are separate rows
    expect(reasonLines.length).toBeGreaterThan(1) // the reason wrapped
    // the reason starts just past the 10-cell label gutter + 2-cell gap, not half-way across the dialog
    expect(Math.min(...reasonLines.map((line) => line.indexOf("read-only reconnaissance")))).toBeLessThanOrEqual(13)
    // and reaches the right edge — the copy affordance sits on the metadata row, so no cell is reserved here
    expect(Math.max(...reasonLines.map((line) => line.trimEnd().length))).toBeGreaterThan(105)
    await setup.renderer.destroy()
  })

  const ledgerGoal = (history: VerdictEntry[]): GoalSnapshot =>
    snapshotGoal({ history, status: "active" } as Partial<GoalSnapshot>)
  const ledgerHistory: VerdictEntry[] = [
    { turn: 1, verdict: "met", reason: "wired the progress bar", at: now - 1000 * 60 * 30 },
    { turn: 2, verdict: "not_met", reason: "typecheck still fails on the CLI flag", at: now - 1000 * 60 * 20 },
    { turn: 3, verdict: "met", reason: "all green including the flag path", at: now - 1000 * 60 * 10 },
    { turn: 4, verdict: "not_met", reason: "", at: now - 1000 * 60 * 5 },
    { turn: 5, verdict: "met", reason: "the full acceptance suite passes", at: now - 1000 * 60 * 2 },
  ]

  test("paints at most three non-empty rows, newest last — glyph, verdict, turn, relative time, reason", async () => {
    const setup = await testRender(
      () => <HistoryBlock goal={ledgerGoal(ledgerHistory)} theme={theme} elapsedMs={() => 1000 * 60 * 30} nowMs={() => now} />,
      { width: 112, height: 30 },
    )
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("why")
    expect(frame).toContain("typecheck still fails on the CLI flag")
    expect(frame).toContain("all green including the flag path")
    expect(frame).toContain("the full acceptance suite passes")
    expect(frame).toContain("turn 2 · 20m ago")
    expect(frame).toContain("turn 3 · 10m ago")
    expect(frame).toContain("turn 5 · 2m ago")
    // the oldest verdicts and the one-empty-reason entry stay out
    expect(frame).not.toContain("wired the progress bar")
    expect(frame).not.toContain("turn 4")
    await setup.renderer.destroy()
  })

  test("clicking a why row copies the raw reason — the row flips ✓ copied in place", async () => {
    const calls: string[] = []
    const setup = await testRender(
      () => <HistoryBlock goal={ledgerGoal(ledgerHistory)} theme={theme} elapsedMs={() => 1000 * 60 * 30} nowMs={() => now} onCopyReason={(reason) => calls.push(reason)} />,
      { width: 112, height: 30 },
    )
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("✓ copied")
    const at = findIn(frame, "typecheck still fails on the CLI flag")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    expect(calls).toEqual(["typecheck still fails on the CLI flag"])
    // the ack rides the short furniture row, not the full-width reason line
    expect(setup.captureCharFrame().split("\n").find((line) => line.includes("not met · turn 2"))!).toContain("✓ copied")
    await setup.renderer.destroy()
  })

  test("why rows render unchanged without onCopyReason — clicks are inert", async () => {
    const setup = await testRender(
      () => <HistoryBlock goal={ledgerGoal(ledgerHistory)} theme={theme} elapsedMs={() => 1000 * 60 * 30} nowMs={() => now} />,
      { width: 112, height: 30 },
    )
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "the full acceptance suite passes")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame().split("\n")[at!.y]!).not.toContain("✓ copied")
    await setup.renderer.destroy()
  })

  test("under mono the copied ack demotes to + copied and no ✓ leaks onto a dumb surface", async () => {
    const calls: string[] = []
    const setup = await testRender(
      () => <HistoryBlock goal={ledgerGoal(ledgerHistory)} theme={theme} elapsedMs={() => 1000 * 60 * 30} nowMs={() => now} onCopyReason={(reason) => calls.push(reason)} mono />,
      { width: 112, height: 30 },
    )
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("✓")
    expect(frame).toContain("why")
    const at = findIn(frame, "the full acceptance suite passes")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    expect(calls).toEqual(["the full acceptance suite passes"])
    const row = setup.captureCharFrame().split("\n").find((line) => line.includes("met · turn 5"))!
    expect(row).toContain("+ copied")
    expect(row).not.toContain("✓ copied")
    await setup.renderer.destroy()
  })

  test("an empty transcript of reasons degrades to no why rows — and the trail still paints", async () => {
    const emptied = ledgerHistory.map((entry) => ({ ...entry, reason: "" }))
    const setup = await testRender(
      () => <HistoryBlock goal={ledgerGoal(emptied)} theme={theme} elapsedMs={() => 1000 * 60 * 30} nowMs={() => now} onCopyReason={() => {}} />,
      { width: 112, height: 30 },
    )
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("why")
    expect(frame).toContain("trail")
    await setup.renderer.destroy()
  })
})

describe("verdict trail as a control (mouse — the why ledger copies reasons)", () => {
  const trailGoal = (): GoalSnapshot => snapshotGoal({
    history: [
      { turn: 1, verdict: "not_met", reason: "api shape still wrong", at: now - 1000 * 60 * 60 },
      { turn: 2, verdict: "met", reason: "refactor landed green", at: now - 1000 * 60 * 30 },
      { turn: 3, verdict: "not_met", reason: "", at: now - 1000 * 60 * 10 }, // an empty reason stays an inert picture
    ],
  })
  const copied: string[] = []
  const trailRender = (goal: GoalSnapshot, width = 100, height = 40) =>
    testRender(() => <HistoryBlock goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyReason={(r) => { copied.push(r) }} />, { width, height })
  const reasonAt = (frame: string, needle: string) => {
    const at = findIn(frame, needle)
    expect(at).toBeDefined()
    return at!
  }

  test("clicking a why row copies that turn's reason — earlier verdicts are reachable", async () => {
    copied.length = 0
    const setup = await trailRender(trailGoal())
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const first = reasonAt(frame, "api shape still wrong")
    const second = reasonAt(frame, "refactor landed green")
    await setup.mockMouse.click(first.x + 4, first.y)
    await setup.mockMouse.click(second.x + 4, second.y)
    await setup.renderOnce()
    expect(copied).toEqual(["api shape still wrong", "refactor landed green"])
    await setup.renderer.destroy()
  })

  test("left click activates, right click is inert — button discipline is the same everywhere else in the dialog", async () => {
    copied.length = 0
    const setup = await trailRender(trailGoal())
    await setup.renderOnce()
    const at = reasonAt(setup.captureCharFrame(), "api shape still wrong")
    await setup.mockMouse.click(at.x + 4, at.y, 2)
    await setup.renderOnce()
    expect(copied).toEqual([])
    await setup.renderer.destroy()
  })

  test("a verdict with an empty reason paints no why row and copies nothing", async () => {
    copied.length = 0
    const setup = await trailRender(trailGoal())
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    // The empty reason is filtered from the why ledger; there is no row to click.
    expect(frame.split("\n").filter((line) => line.includes("turn 3")).length).toBe(1) // the verdict trail still paints the dot
    await setup.mockMouse.click(reasonAt(frame, "api shape still wrong").x + 4, reasonAt(frame, "api shape still wrong").y, 2)
    await setup.renderOnce()
    expect(copied).toEqual([])
    await setup.renderer.destroy()
  })

  test("the frame carries no hover tag under the mouse; a click adds the copied acknowledgment; the resting frame never changes", async () => {
    copied.length = 0
    const setup = await trailRender(trailGoal())
    await setup.renderOnce()
    const rest = setup.captureCharFrame()
    expect(rest).not.toContain("✓ copied")
    const at = reasonAt(rest, "refactor landed green")
    await setup.mockMouse.moveTo(at.x + 4, at.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toBe(rest)
    await setup.mockMouse.click(at.x + 4, at.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame().split("\n").find((line) => line.includes("✓ copied"))).toContain("turn 2")
    expect(copied).toEqual(["refactor landed green"])
    await setup.renderer.destroy()
  })
})

describe("history copy faults reach the host log", () => {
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

  const faultGoal = (): GoalSnapshot => snapshotGoal({
    history: [
      { turn: 1, verdict: "not_met", reason: "api shape still wrong", at: now - 1000 * 60 * 60 },
      { turn: 2, verdict: "met", reason: "refactor landed green", at: now - 1000 * 60 * 30 },
      { turn: 3, verdict: "met", reason: "the full acceptance suite passes", at: now - 1000 * 60 * 10 },
    ],
  })

  const throwingRender = (onCopyReason: (reason: string) => void) =>
    testRender(() => <HistoryBlock goal={faultGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyReason={onCopyReason} />, { width: 112, height: 40 })

  test("a throwing why-row copy logs history copy reason failed and paints no copied ack", async () => {
    const captured = captureConsoleError()
    const setup = await throwingRender(() => { throw new Error("clipboard blocked") })
    try {
      await setup.renderOnce()
      const at = findIn(setup.captureCharFrame(), "refactor landed green")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x + 4, at!.y)
      await setup.renderOnce()
    } finally {
      const frame = setup.captureCharFrame()
      await setup.renderer.destroy()
      captured.restore()
      expect(frame).not.toContain("✓ copied")
    }
    expect(captured.countFor("goal-loop: history copy reason failed")).toBe(1)
    expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "clipboard blocked")).toBe(true)
  })

  test("a throwing trail-dot copy logs history trail copy failed and paints no copied ack", async () => {
    const captured = captureConsoleError()
    const setup = await throwingRender(() => { throw new Error("clipboard blocked") })
    try {
      await setup.renderOnce()
      const frame = setup.captureCharFrame()
      const lines = frame.split("\n")
      const trailY = lines.findIndex((line) => line.includes("trail"))
      expect(trailY).toBeGreaterThanOrEqual(0)
      const trailLine = lines[trailY]!
      const glyphAt = Math.min(...["✓", "✗", "⊘"].map((glyph) => trailLine.indexOf(glyph)).filter((index) => index >= 0))
      expect(Number.isFinite(glyphAt)).toBe(true)
      await setup.mockMouse.click(glyphAt, trailY)
      await setup.renderOnce()
    } finally {
      const frame = setup.captureCharFrame()
      await setup.renderer.destroy()
      captured.restore()
      expect(frame).not.toContain("✓ copied")
    }
    expect(captured.countFor("goal-loop: history trail copy failed")).toBe(1)
  })
})

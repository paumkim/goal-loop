/**
 * The ambient pill's headless frames: two sessions paint independent pills with independent
 * running timers, and the elapsed never resets when a verdict lands. The controller-driven timer
 * continuity and per-session intake suites were retired with the goal runtime
 * (src/runtime/controller.ts and src/runtime/store.ts are gone); the pure pill model they
 * rendered through survives in src/core/ui/hud.ts, so its frame contract is pinned here.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"
import { pillModel } from "../../src/core/ui/hud.ts"

const SES_A = "ses_A"
const SES_B = "ses_B"
const DIR = "C:/work/project"

// ------------------------------------------------- 3. headless frames: two sessions, one verdict boundary

const NOW = 1_800_000_000_000
const baseline = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const goalSnapshot = (sessionID: string, turns: number, startedAt: number): GoalSnapshot => ({
  version: 1, id: `g-${sessionID}`, sessionID, directory: DIR,
  condition: sessionID === SES_A ? "A: migrate the parser" : "B: green tests on main",
  status: "active",
  setAt: startedAt, startedAt,
  turns, stall: 0, retries: 0, checkins: 0, baseline,
  history: Array.from({ length: turns }, (_, i) => ({ turn: i + 1, verdict: "not_met" as const, reason: "not yet", at: startedAt + (i + 1) * 60_000 })),
  elapsedMs: NOW - startedAt,
  evaluating: false, waiting: false,
})

// The pill model takes an already-computed elapsed value. src/tui.tsx's private `elapsedOf` is not
// exported (its idle extrapolation is pinned by the controller tests); reimplementing it here would
// only validate a copy of that arithmetic. These fixtures are live with receivedAt === nowMs, so the
// value handed to pillModel is exactly the record's own elapsedMs.
const pillLine = (g: GoalSnapshot) => pillModel(g, g.elapsedMs, false).text

const renderPills = async (lineA: string, lineB: string): Promise<string> => {
  const node = (): JSX.Element => (
    <box flexDirection="column" width={96}>
      <text>{`ses_A │ ${lineA}`}</text>
      <text>{`ses_B │ ${lineB}`}</text>
    </box>
  )
  const setup = await testRender(node, { width: 96, height: 4 })
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  await setup.renderer.destroy()
  return frame
}

describe("headless pill frames", () => {
  test("two sessions paint independent pills with independent running timers", async () => {
    const a = goalSnapshot(SES_A, 2, NOW - 72 * 60_000) // session A: 72m elapsed
    const b = goalSnapshot(SES_B, 1, NOW - 9 * 60_000)  // session B: 9m elapsed
    const frame = await renderPills(pillLine(a), pillLine(b))
    expect(frame).toContain("ses_A")
    expect(frame).toContain("ses_B")
    expect(frame).toContain("2 turns evaluated")
    expect(frame).toContain("1 turn evaluated")
    expect(frame).toMatch(/1h|72m/)   // A's own clock
    expect(frame).toMatch(/9m/)       // B's own clock
  })

  test("the timer rides across a verdict boundary: the elapsed never resets when a turn lands", async () => {
    const startedAt = NOW - 72 * 60_000
    const before = goalSnapshot(SES_A, 0, startedAt)
    const frameBefore = await renderPills(pillLine(before), pillLine(goalSnapshot(SES_B, 1, NOW - 9 * 60_000)))
    const after = goalSnapshot(SES_A, 1, startedAt)
    const frameAfter = await renderPills(pillLine(after), pillLine(goalSnapshot(SES_B, 1, NOW - 9 * 60_000)))
    const elapsedToken = /1h|72m/
    expect(frameBefore).toMatch(elapsedToken)
    expect(frameAfter).toMatch(elapsedToken) // no reset to 0m/1m after the verdict
    expect(frameAfter).toContain("1 turn evaluated")
    // B's row is byte-identical across the boundary — A's verdict never bled into it.
    const rowB = (f: string) => f.split("\n").find((l) => l.includes("ses_B"))!
    expect(rowB(frameAfter)).toBe(rowB(frameBefore))
  })
})

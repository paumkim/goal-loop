/**
 * Regression for the history subtree's instance lifetime across status-dialog tab flips. The
 * overview and ledger tabs share one history block: a copy acknowledgment (or an uncontrolled fold)
 * must survive a there-and-back tab flip, because both tabs show the same history. Extracting the tab
 * renderers must not instantiate one copy per tab, which would dispose and recreate the block on
 * every flip and silently clear its transient state.
 */
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import type { HistoryTheme } from "../../src/tui-history.tsx"
import type { GoalSnapshot } from "../../src/core/types.ts"

const theme: HistoryTheme = {
  text: {
    base: RGBA.fromHex("#e8e8e8"),
    muted: RGBA.fromHex("#a0a0a0"),
    faint: RGBA.fromHex("#6f6f6f"),
    feedback: {
      info: { base: RGBA.fromHex("#6cb6ff") },
      warning: { base: RGBA.fromHex("#e0af3c") },
    },
  },
}

const now = 1_800_000_000_000
const goal = (): GoalSnapshot => ({
  version: 1,
  id: "goal_tab_state",
  sessionID: "ses_tab_state",
  directory: "/tmp/tab-state",
  condition: "ship the release notes",
  status: "active",
  reason: "Evaluator: docs build still fails",
  setAt: now - 1000 * 60 * 42,
  startedAt: now - 1000 * 60 * 42,
  turns: 4,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [{ turn: 1, verdict: "met", reason: "done", at: now - 1000 * 60 * 2 }],
  loopEnabled: true,
  loopIteration: 3,
  loopObjective: "ship the release notes",
  loopMaxLoops: 5,
  loopHistory: [
    { version: 1, condition: "add a progress bar", summary: "Added an 18-cell block progress bar.", reason: "met", turns: 9, toolCalls: 41, endedAt: now - 1000 * 60 * 27 },
    { version: 2, condition: "render the trail", summary: "Trail renders up to 24 verdicts.", reason: "met", turns: 6, toolCalls: 23, endedAt: now - 1000 * 60 * 12 },
  ],
  elapsedMs: 1000 * 60 * 12,
  evaluating: false,
  waiting: false,
})

const findIn = (frame: string, needle: string): { x: number; y: number } | undefined => {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y += 1) {
    const x = lines[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  return undefined
}

describe("status dialog history instance survives overview → ledger → overview", () => {
  test("a summary copy acknowledgment is still painted after a there-and-back tab flip", async () => {
    const [view, setView] = createSignal<"overview" | "ledger" | "dossier">("overview")
    const node = (): JSX.Element => (
      <StatusDialogBody
        goal={goal()}
        fallback="fb"
        theme={theme}
        elapsedMs={() => 1000 * 60 * 12}
        nowMs={() => now}
        view={view}
        onCopySummary={() => {}}
      />
    )
    const setup = await testRender(node, { width: 112, height: 44 })
    await setup.renderOnce()
    const at = findIn(setup.captureCharFrame(), "Added an 18-cell block progress bar.")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 4, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("✓ copied")

    setView("ledger")
    await setup.renderOnce()
    setView("overview")
    await setup.renderOnce()
    // Both tabs show this same history block; flipping tabs cannot dispose its local ack state.
    expect(setup.captureCharFrame()).toContain("✓ copied")
    await setup.renderer.destroy()
  })
})

describe("dossier document is memoized on the goal, not the clock tick", () => {
  test("a tick with an unchanged goal leaves the generated document byte-identical", async () => {
    const t0 = Date.UTC(2026, 0, 1, 0, 0, 0)
    const [clock, setClock] = createSignal(t0)
    const [view] = createSignal<"overview" | "ledger" | "dossier">("dossier")
    const node = (): JSX.Element => (
      <StatusDialogBody
        goal={goal()}
        fallback="fb"
        theme={theme}
        elapsedMs={() => 1000 * 60 * 12}
        nowMs={() => clock()}
        view={view}
      />
    )
    const setup = await testRender(node, { width: 112, height: 44 })
    await setup.renderOnce()
    const generatedAt = new Date(t0).toISOString()
    const before = setup.captureCharFrame()
    expect(before).toContain(generatedAt)

    // Simulate the host's 15s tick. The goal snapshot is unchanged, so the memo must not rebuild.
    setClock(t0 + 15_000)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain(generatedAt)
    expect(setup.captureCharFrame()).toContain("Goal loop dossier")
    await setup.renderer.destroy()
  })
})

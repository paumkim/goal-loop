/**
 * Render-layer proof that the context meter paints the finite post-compaction size once it is
 * re-derived, and that a `changed` snapshot without a measurement carries the last known count
 * forward instead of flickering to "unknown". Headless testRender + captureCharFrame
 * (test/bunfig.toml solid preload); no live-TUI claims.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { HudCard } from "../../src/hud-card.tsx"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import type { HistoryTheme } from "../../src/tui-history.tsx"
import { estimateContextTokens } from "../../src/core/judging/context-size.ts"
import { preserveCarriedFields } from "../../src/core/telemetry/entries.ts"
import type { GoalSnapshot, VerdictEntry } from "../../src/core/foundation/types.ts"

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
const baseline = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const verdicts = (list: VerdictEntry["verdict"][]): VerdictEntry[] =>
  list.map((verdict, index) => ({ turn: index + 1, verdict, reason: verdict === "met" ? "done" : "not yet", at: now - 1000 * 60 * (list.length - index) }))

const goalSnapshot = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal_test",
  sessionID: "ses_test",
  directory: "/tmp/test",
  condition: "ship the release notes",
  status: "active",
  reason: "Evaluator: docs build still fails",
  setAt: now - 1000 * 60 * 42,
  startedAt: now - 1000 * 60 * 42,
  turns: 4,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline,
  history: verdicts(["met", "not_met", "met"]),
  elapsedMs: 1000 * 60 * 12,
  evaluating: false,
  waiting: false,
  ...overrides,
})

const assistant = (input: number, cacheRead = 0) => ({
  type: "assistant",
  tokens: { input, output: 50, reasoning: 0, cache: { read: cacheRead, write: 0 } },
})
const compaction = () => ({ type: "compaction", status: "completed", reason: "auto", summary: "lossy summary" })

// The pre-compaction context carries a huge step (180k in); after the landing, only the fresh
// post-compaction assistant may be read.
const postCompaction = [assistant(180_000, 5_000), compaction(), assistant(9_000, 500)]
const freshSize = estimateContextTokens(postCompaction)

const stale = goalSnapshot({ contextSize: 185_000, contextLimit: 150_000 })
// The `changed` snapshot right after the landing: no measurement of its own.
const landed = (() => {
  const { contextSize: _drop, ...rest } = stale
  return rest
})() as unknown as GoalSnapshot

const render = async (node: () => JSX.Element, width = 112, height = 40): Promise<string> => {
  const setup = await testRender(node, { width, height })
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  await setup.renderer.destroy()
  return frame
}

describe("context size after a simulated compaction", () => {
  test("the estimator reads the post-compaction window: known, finite, below the stale total", () => {
    expect(freshSize).toBe(9_500)
    expect(Number.isFinite(freshSize)).toBe(true)
    expect(freshSize as number).toBeLessThan(185_000)
  })

  test("card: a changed snapshot without a measurement carries the last known count forward", async () => {
    const merged = preserveCarriedFields(stale, landed)
    expect(merged?.contextSize).toBe(185_000)
    const frame = await render(() => <HudCard goal={merged!} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).toContain("185k")
    expect(frame).not.toContain("unknown")
  })

  test("card: once the count is re-derived, the finite post-compaction size paints", async () => {
    const merged = preserveCarriedFields(stale, landed)
    const fresh = { ...merged!, contextSize: freshSize }
    const frame = await render(() => <HudCard goal={fresh} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).toContain("9.5k")
    expect(frame).toContain("6%")
    expect(frame).not.toContain("185k")
    expect(frame).not.toContain("unknown")
  })

  test("dialog: the finite post-compaction size paints in the overview meter", async () => {
    const fresh = { ...landed, contextSize: freshSize }
    const frame = await render(() => <StatusDialogBody goal={fresh} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("9.5k")
    expect(frame).not.toContain("185k")
    expect(frame).not.toContain("unknown")
  })
})

describe("context meter capacity comes from the model window", () => {
  const size = 30_000
  const card = (overrides: Partial<GoalSnapshot>) =>
    render(() => <HudCard goal={goalSnapshot({ contextSize: size, ...overrides })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
  const dialog = (overrides: Partial<GoalSnapshot>) =>
    render(() => <StatusDialogBody goal={goalSnapshot({ contextSize: size, ...overrides })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
  const contextRow = (frame: string) => frame.split("\n").find((row) => row.includes("context")) ?? ""

  test("card: contextLimit is the denominator and the percentage", async () => {
    const frame = await card({ contextLimit: 150_000 })
    expect(frame).toContain("30k of 150k")
    expect(frame).toContain("20%")
  })

  test("card: without a model window no meter paints — only a bare ~30k tokens row", async () => {
    const row = contextRow(await card({}))
    expect(row).toContain("~30k tokens")
    expect(row).not.toContain(" of ")
    expect(row).not.toContain("%")
    expect(row).not.toContain("█")
  })

  test("dialog: contextLimit is the denominator and the percentage", async () => {
    const frame = await dialog({ contextLimit: 150_000 })
    expect(frame).toContain("30k of 150k")
    expect(frame).toContain("20%")
  })

  test("dialog: without a model window no meter paints — only a bare ~30k tokens row", async () => {
    const row = contextRow(await dialog({}))
    expect(row).toContain("~30k tokens")
    expect(row).not.toContain(" of ")
    expect(row).not.toContain("%")
    expect(row).not.toContain("█")
  })
})

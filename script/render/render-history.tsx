/**
 * Headless render check for the goal-history component (`src/tui-history.tsx`). Mounts HistoryBlock
 * in @opentui's test renderer with a fixed-size frame and prints the captured character grid, so the
 * verdict trail / why ledger / history block can be eyeballed without a live TUI. Not shipped
 * (script/ is not in package.json `files`).
 *
 *   bun --preload @opentui/solid/preload script/render/render-history.tsx [width] [height] [--empty]
 * Width defaults to 112 (the dialog's realistic inner width); 96 clips the fullest rail row.
 *
 * Modes: default prints four plain-goal frames over HistoryBlock (a full verdict trail, a paused
 * snapshot, an achieved snapshot, and a fresh goal); --empty prints the empty-history frame.
 * --mono prints every frame under reduced color: the smoke arm for the NO_COLOR / TERM=dumb
 * contract — glyphs demote to ASCII (verified by the smoke test) and no frame may regress.
 */
import { testRender } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import { HistoryBlock, type HistoryTheme } from "../../src/tui-history.tsx"
import { positiveFinite as checkPositiveFinite } from "./positive-finite.ts"
import { PALETTE } from "./render-theme.ts"
import { monoFlag } from "./render-fixtures.ts"
import type { GoalSnapshot, Verdict } from "../../src/core/foundation/types.ts"

/** [width, height, --flags…]: flags may appear in any slot; positionals must be positive finite numbers. */
const rawArgv = process.argv.slice(2)
const usage = "usage: bun --preload @opentui/solid/preload script/render/render-history.tsx [width] [height] [--empty] [--mono]"
if (rawArgv.length === 1 && (rawArgv[0] === "--help" || rawArgv[0] === "-h")) {
  console.log(usage)
  process.exit(0)
}
const positional = rawArgv.filter(a => !a.startsWith("--"))
const flagArgs = rawArgv.filter(a => a.startsWith("--"))
// A repeated flag is a mistyped argv, not two settings: usage exit 2, as render-card rejects duplicate --mono.
if (positional.length > 2 || new Set(flagArgs).size !== flagArgs.length || flagArgs.some(arg => arg !== "--empty" && arg !== "--mono")) {
  console.error(usage)
  process.exit(2)
}
const positiveFinite = (value: string | undefined, dflt: number, name: string): number =>
  checkPositiveFinite(value, dflt, `render-history.tsx: ${name}`)
const width = positiveFinite(positional[0], 112, "width")
const height = positiveFinite(positional[1], 34, "height")
const empty = flagArgs.includes("--empty")
const mono = monoFlag(flagArgs)

const theme: HistoryTheme = {
  text: {
    base: PALETTE.base,
    muted: PALETTE.muted,
    faint: PALETTE.faint,
    feedback: {
      info: { base: PALETTE.info },
      warning: { base: PALETTE.warning },
    },
  },
}

const now = Date.now()
const verdicts: Verdict[] = ["not_met", "not_met", "met", "not_met", "met", "not_met", "not_met", "met", "not_met", "met", "not_met", "met", "not_met", "not_met", "met", "not_met", "met", "not_met", "met", "not_met", "not_met", "met", "not_met", "not_met", "met", "not_met", "met", "not_met", "met", "not_met"]

const baseline = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const spend = { cost: 0.42, input: 182_000, output: 21_400, reasoning: 3_100, cacheRead: 96_000, cacheWrite: 0 }

const baseGoal: GoalSnapshot = {
  version: 1,
  id: "goal_demo",
  sessionID: "ses_demo",
  directory: "/tmp/demo",
  condition: "the release notes describe the new verifier gate",
  status: "active",
  reason: "Evaluator: docs build still fails on the config page",
  setAt: now - 1000 * 60 * 42,
  startedAt: now - 1000 * 60 * 42,
  turns: 4,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline,
  history: empty ? [] : [
    ...verdicts.map((verdict, index) => ({ turn: index + 1, verdict, reason: verdict === "met" ? "done" : "not yet", at: now - 1000 * 60 * (42 - index), toolCalls: verdict === "met" ? 3 : 2, spend: { ...spend, cost: 0.1 } })),
    { turn: 3, verdict: "not_met" as Verdict, reason: "still not", at: now - 1000 * 10 },
  ],
  elapsedMs: 1000 * 60 * 12,
  evaluating: false,
  waiting: false,
  spend,
}

const plainGoal: GoalSnapshot = {
  ...baseGoal,
  id: "goal_plain",
  condition: "the release notes describe the new verifier gate",
  reason: "Evaluator: docs build still fails on the config page",
  turns: verdicts.length + 4,
  history: (() => {
    const base = verdicts.map((verdict, index) => ({ turn: index + 1, verdict, reason: verdict === "met" ? "done" : "still not", at: now - 1000 * 60 * (42 - index) }))
    const tail = ["not_met", "not_met", "not_met", "not_met"].map((verdict, index) => ({ turn: verdicts.length + index + 1, verdict: verdict as Verdict, reason: "still not", at: now - 1000 * 60 * (4 - index) }))
    return [...base, ...tail]
  })(),
}

const pausedGoal: GoalSnapshot = {
  ...baseGoal,
  id: "goal_paused",
  status: "paused",
  reason: "Paused after 3 consecutive turns without tool use; resume with /goal to continue.",
  stall: 3,
  retries: 2,
}

const achievedGoal: GoalSnapshot = {
  ...baseGoal,
  id: "goal_achieved",
  status: "achieved",
  reason: "Condition met — the verifier gate closed it",
  turns: 3,
  elapsedMs: 1000 * 60 * 39,
}

const freshGoal: GoalSnapshot = {
  ...plainGoal,
  id: "goal_fresh",
  reason: undefined,
  turns: 0,
  history: [],
  elapsedMs: 1000 * 60 * 2,
}

const frames: Array<[string, () => JSX.Element]> = empty
  ? [["plain · empty history", () => <HistoryBlock goal={baseGoal} theme={theme} mono={mono} elapsedMs={() => 1000 * 60 * 12 + 1000 * 37} />]]
  : [
      ["plain · 34 verdicts, trailing streak", () => <HistoryBlock goal={plainGoal} theme={theme} mono={mono} elapsedMs={() => 1000 * 60 * 41} />],
      ["plain · paused snapshot", () => <HistoryBlock goal={pausedGoal} theme={theme} mono={mono} elapsedMs={() => 1000 * 60 * 12} />],
      ["plain · achieved snapshot", () => <HistoryBlock goal={achievedGoal} theme={theme} mono={mono} elapsedMs={() => 1000 * 60 * 39} />],
      ["plain · fresh, no verdicts yet", () => <HistoryBlock goal={freshGoal} theme={theme} mono={mono} elapsedMs={() => 1000 * 60 * 2} />],
    ]

for (const [name, renderFrame] of frames) {
  const setup = await testRender(
    () => (
      <box width={width} height={height} flexDirection="column" padding={1}>
        {renderFrame()}
      </box>
    ),
    { width, height },
  )
  await setup.renderOnce()
  console.log(`=== ${name}${mono ? " · mono" : ""} ===`)
  console.log(setup.captureCharFrame())
  await setup.renderer.destroy()
}
process.exit(0)

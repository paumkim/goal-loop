/**
 * Headless render of the full `/goal` detail dialog (clamped column + host-chrome layout + scrollbox +
 * StatusDialogBody). Not shipped (script/ is not in package.json `files`).
 *
 *   bun --preload @opentui/solid/preload script/render/render-dialog.tsx [--buggy] [--width=N] [--height=N] [--pinned] [--copied] [--achieved] [--pileup] [--mono] [--bench=N]
 *
 * --buggy reproduces the pre-fix configuration (shared scrollbarOptions visible: true, forced horizontal track);
 * the default prints the fixed configuration (auto scrollbar visibility, scrollX off, 3-cell body gutter).
 * --width pins the frame width (default 150, 100 under --pileup) — the host hands the width through, so the floor and the
 * footer tier boundaries can be eyeballed (80 = short hint + compact labels, ~100 = short hint + noun
 * labels, >= ~140 = full key hint). --pinned paints the pin button flipped, --copied paints the copy
 * button acknowledged, --mono prints under reduced color (NO_COLOR set) with ASCII glyphs.
 * --pileup renders a stress frame: a massive goal (long condition/reason) with many live goals in
 * elsewhere (expanded) so alignment and consistency under pile-up can be eyeballed headlessly.
 * --height pins the frame height (default 46, 80 under --pileup), so tall-frame scrollbox layout can be
 * inspected headlessly. --bench=N renders N frames and prints avg/min/max ms per frame; 0 (default) skips it.
 * The footer is the real DialogFooter, never a hand-painted line. Both arms paint the verify section
 * (the last evaluator.verifyCommand gate's own output — the dialog's proof panel).
 */
import { TextAttributes } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import { DialogFooter, type HudCardTheme } from "../../src/hud-card.tsx"
import { goalGlyph } from "../../src/core/ui/format.ts"
import { positiveFinite } from "./positive-finite.ts"
import { PALETTE } from "./render-theme.ts"
import { monoFlag } from "./render-fixtures.ts"
import { motionDisabled } from "../../src/core/ui/hud.ts"
import type { HistoryTheme } from "../../src/tui-history.tsx"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

const usage = "usage: bun --preload @opentui/solid/preload script/render/render-dialog.tsx [--buggy] [--pileup] [--pinned] [--copied] [--achieved] [--mono] [--width=N] [--height=N] [--bench=N]"
if (process.argv.length === 3 && (process.argv[2] === "--help" || process.argv[2] === "-h")) {
  console.log(usage)
  process.exit(0)
}
// A repeated flag is a mistyped argv, not two settings: usage exit 2, as render-card rejects duplicate --mono.
const flagNames = process.argv.slice(2).map((arg) => arg.split("=")[0])
if (new Set(flagNames).size !== flagNames.length) {
  console.error(usage)
  process.exit(2)
}
const boolFlags = new Set(["--buggy", "--pileup", "--pinned", "--copied", "--achieved", "--mono"])
for (const arg of process.argv.slice(2)) {
  if (!boolFlags.has(arg) && !arg.startsWith("--width=") && !arg.startsWith("--height=") && !arg.startsWith("--bench=")) {
    console.error(usage)
    process.exit(2)
  }
}

const buggy = process.argv.includes("--buggy")
const pileup = process.argv.includes("--pileup")
/** --width=/--height=: must parse to a positive finite number; a bare "--width=abc" used to paint a NaN-wide frame silently. */
const positiveFiniteFlag = (name: string, dflt: number): number =>
  positiveFinite(process.argv.slice(2).find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3), dflt, `render-dialog.tsx: --${name}`)
/** --bench differs from width/height: zero is the documented "skip benching" value. */
const nonNegativeFiniteFlag = (name: string, dflt: number): number => {
  const value = process.argv.slice(2).find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
  if (value === undefined) return dflt
  const n = Number(value)
  if (value === "" || !Number.isFinite(n) || n < 0) {
    console.error(`render-dialog.tsx: --${name} must be a non-negative finite number (got ${value})`)
    process.exit(2)
  }
  return n
}
const height = positiveFiniteFlag("height", pileup ? 80 : 46)
const width = positiveFiniteFlag("width", pileup ? 100 : 150)
const pinned = process.argv.includes("--pinned")
const copied = process.argv.includes("--copied")
const achieved = process.argv.includes("--achieved")
const mono = monoFlag()
/** --bench=N: render N frames and print avg/min/max ms per frame (renderOnce + captureCharFrame, the same work a keystroke triggers). 0 = skip benching. */
const bench = nonNegativeFiniteFlag("bench", 0)
const now = Date.now()

const theme: HistoryTheme & HudCardTheme = {
  text: {
    base: PALETTE.base,
    muted: PALETTE.muted,
    faint: PALETTE.faint,
    feedback: {
      info: { base: PALETTE.info },
      warning: { base: PALETTE.warning },
      error: { base: PALETTE.error },
    },
  },
  border: { base: PALETTE.border },
  background: { raised: { high: PALETTE.raised } },
}

const verdicts = [
  "met", "met", "met", "not_met", "met", "not_met", "met", "met", "not_met", "met", "met", "met", "not_met", "met", "met", "met", "not_met", "met", "met", "met", "met", "not_met", "met", "met", "met", "met", "met", "not_met", "met", "met",
] as const

const baseGoal: GoalSnapshot = {
  version: 1,
  id: "goal_dialog",
  sessionID: "ses_dialog",
  directory: "/tmp/dialog",
  condition:
    "keep the terminal tui display of the goal-loop beautiful and legible as it shows the goal histories, with no rough edges, no inconsistent scrolling, and consistent spacing across every section of the dialog",
  status: achieved ? "achieved" : "paused",
  reason: achieved
    ? undefined
    : "Paused after 2 consecutive turns without tool use. Send a message to resume, or /goal clear.",
  setAt: now - 1000 * 60 * 40,
  startedAt: now - 1000 * 60 * 40,
  turns: 1,
  stall: 1,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: verdicts.map((verdict, index) => ({ turn: index + 1, verdict, reason: verdict === "met" ? "done" : "not yet", at: now - 1000 * 60 * (40 - index) })),
  elapsedMs: 1000 * 120,
  evaluating: false,
  waiting: false,
  spend: { cost: 0.9, input: 742_000, output: 2_100, reasoning: 0, cacheRead: 739_000, cacheWrite: 0 },
  lastVerify: { command: "bun run check", code: 0, tail: "spec-check: ok (44 files, 907 tests match SPEC.md)\nok: loaded TUI plugin", at: now - 1000 * 60 * 4 },
}

const pileupOthers: GoalSnapshot[] = Array.from({ length: 12 }, (_, i) => ({
  version: 1,
  id: `goal_other_${i}`,
  sessionID: `ses_other_${i}_abcdefgh`,
  directory: "/tmp/dialog",
  condition: `Another goal number ${i + 1} with a fairly long condition text that describes what this session is trying to accomplish in detail ${i}`,
  status: (i % 3 === 0 ? "paused" : "active") as GoalSnapshot["status"],
  setAt: now - 1000 * 60 * (i + 5),
  startedAt: now - 1000 * 60 * (i + 5),
  turns: i + 2,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [],
  elapsedMs: 1000 * 60 * (i + 1),
  evaluating: false,
  waiting: false,
}))

const goal: GoalSnapshot = pileup
  ? {
      ...baseGoal,
      condition:
        "improve the terminal tui dialog display on detail view when goals are starting to pile up. " +
        "This is a very long massive goal condition that keeps going and going with lots of detail about layout consistency, spacing, alignment, truncation, wrapping behavior, and how the dialog should look when there are many goals running simultaneously across different sessions in the same directory and each goal has its own long objective and history and the elsewhere section becomes very crowded and the detail view starts breaking visually with inconsistent design patterns throughout the terminal tui interface. ".repeat(3),
      reason:
        "Last evaluator said: " +
        "this is a detailed reason that explains what is still missing and what needs to be done next in great detail so the row must stay consistent while the text wraps across many lines. ".repeat(3),
      turns: 15,
    }
  : baseGoal

const others: readonly GoalSnapshot[] = pileup
  ? pileupOthers
  : [{ ...baseGoal, sessionID: "ses_render_foreign", id: "goal_render_foreign", condition: "ship the release notes before friday" }]

const sessionLabel = (id: string): string => {
  if (id === "ses_render_foreign") return "brisk-falcon"
  if (pileup) return `session-${id.split("_")[2] ?? id}`
  return id
}

const setup = await testRender(
  () => (
    <box width={width} height={height} flexDirection="column" paddingLeft={1} paddingRight={1} paddingBottom={0} paddingTop={0} gap={1}>
      <box flexDirection="row" justifyContent="space-between" gap={2} flexShrink={0}>
        <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
          {goalGlyph(motionDisabled(process.env))} /goal
        </text>
        <text fg={theme.text.muted} flexShrink={0}>
          esc
        </text>
      </box>
      <scrollbox
        flexGrow={1}
        stickyScroll={false}
        {...(buggy
          ? { scrollbarOptions: { visible: true }, contentOptions: { minHeight: 0 } }
          : { scrollX: false, contentOptions: { minHeight: 0 } })}
      >
        <StatusDialogBody
          goal={goal}
          fallback="no cached goal snapshot"
          theme={theme}
          elapsedMs={() => 1000 * 120}
          nowMs={() => now}
          mono={mono}
          onCopyCondition={() => {}}
          onCopyReason={() => {}}
          onCopyVerify={() => {}}
          onViewTranscript={() => {}}
          others={others}
          sessionLabel={sessionLabel}
          expandedOthers={pileup ? () => true : undefined}
        />
      </scrollbox>
      <DialogFooter
        theme={theme}
        pinned={() => pinned}
        copied={() => copied}
        mono={mono}
        onCopy={() => {}}
        onTogglePin={() => {}}
        onClear={() => {}}
      />
    </box>
  ),
  { width, height },
)
await setup.renderOnce()
if (bench > 0) {
  const times: number[] = []
  for (let frame = 0; frame < bench; frame++) {
    const started = performance.now()
    await setup.renderOnce()
    setup.captureCharFrame()
    times.push(performance.now() - started)
  }
  const total = times.reduce((sum, ms) => sum + ms, 0)
  console.log(`bench: ${bench} frames · avg ${(total / times.length).toFixed(2)}ms · min ${Math.min(...times).toFixed(2)}ms · max ${Math.max(...times).toFixed(2)}ms`)
  await setup.renderer.destroy()
  process.exit(0)
}
console.log(buggy ? "=== buggy scrollbox configuration ===" : "=== fixed scrollbox configuration ===")
console.log(setup.captureCharFrame())
await setup.renderer.destroy()
process.exit(0)

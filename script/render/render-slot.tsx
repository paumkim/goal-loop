/**
 * Headless render of the `session.composer.top` mount — the pill and the card through ONE slot,
 * the way src/tui.tsx wires them — to prove the two layers never paint on top of each other.
 * Mounts the real pill line (pillModel at the same width budget) and the real HudCard inside one
 * zero-flow absolutely-positioned mount; the pill's mount gate (`<Show when={!cardFor()}>`) is
 * mirrored literally, and the source-of-truth gate in src/tui.tsx is pinned separately by
 * test/tui-pill-card-coherence.test.tsx. Not shipped (script/ is not in package.json `files`).
 *
 *   bun --preload @opentui/solid/preload script/render/render-slot.tsx [--width=N]
 *
 * Frames:
 *   === slot · card open — the pill is suppressed, the card holds the row ===
 *   === slot · card closed — the pill paints, no card under it               ===
 * For machine checks the script prints two verdict lines:
 *   pill-in-open-card-frame=no    (must be no  — the pill never paints behind/under the card)
 *   pill-in-closed-card-frame=yes (must be yes — closing the card restores the pill)
 */
import { RGBA, TextAttributes } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { HudCard, hudCardRows, type HudCardTheme } from "../../src/hud-card.tsx"
import { pillModel, type NeutralTheme } from "../../src/core/ui/hud.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"
import { widthFlag } from "./width-flag.ts"
import { PALETTE } from "./render-theme.ts"
import { verdicts } from "./render-fixtures.ts"
import { positiveFinite } from "./positive-finite.ts"

const usage = "usage: bun --preload @opentui/solid/preload script/render/render-slot.tsx [--width=N]"
const renderArgv = process.argv.slice(2)
if (renderArgv.length === 1 && (renderArgv[0] === "--help" || renderArgv[0] === "-h")) {
  console.log(usage)
  process.exit(0)
}
// A repeated flag is a mistyped argv, not two settings: usage exit 2, as render-card rejects duplicate --mono.
const flagNames = renderArgv.map((arg) => arg.split("=")[0])
if (new Set(flagNames).size !== flagNames.length) {
  console.error(usage)
  process.exit(2)
}
for (const arg of renderArgv) {
  if (!arg.startsWith("--width=")) {
    console.error(usage)
    process.exit(2)
  }
}
// widthFlag keeps its fallback pins as a pure helper; an explicit --width must be positive here.
positiveFinite(renderArgv.find((arg) => arg.startsWith("--width="))?.slice("--width=".length), 80, "render-slot.tsx: --width")

const terminal = widthFlag(process.argv.slice(2), 80)

const theme: HudCardTheme & NeutralTheme<RGBA> = {
  text: {
    base: PALETTE.base,
    muted: PALETTE.muted,
    faint: PALETTE.faint,
    feedback: {
      info: { base: PALETTE.info },
      warning: { base: PALETTE.warning },
      error: { base: PALETTE.error },
      success: { base: PALETTE.success },
    },
  },
  border: { base: PALETTE.border },
  background: { raised: { high: PALETTE.raised } },
}

const now = 1_800_000_000_000
const goal: GoalSnapshot = {
  version: 1,
  id: "goal_slot",
  sessionID: "ses_slot",
  directory: "/tmp/slot",
  stall: 0,
  condition: "make every loop iteration visible at a glance in the /goal dialog",
  status: "active",
  startedAt: now - 1000 * 60 * 42,
  setAt: now - 1000 * 60 * 42,
  turns: 31,
  elapsedMs: 1000 * 60 * 42,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: verdicts(["met", "not_met", "met", "met", "not_met", "met", "met"], now),
  evaluating: false,
  waiting: false,
  spend: { input: 1_480_000, output: 2_100, reasoning: 0, cacheRead: 739_000, cacheWrite: 0, cost: 0.9 },
}

// The pill line exactly as tui.tsx composes it (post-Workstream XV: no leading glyph; the breath
// dot is part of the model text at the given phase). The leading icon owns cell 0 — no left padding —
// so the label keeps a 1-cell right margin. Production budget (src/tui/app.tsx) is
// max(8, width − 1 margin − 2 caret − landing suffix − badge cells); this still has no
// landing suffix or badge, so use max(8, width − 3). Using width − 1 painted the repro up to
// 2+badge cells wider than the real TUI and hid clipping bugs.
const model = pillModel(goal, 1000 * 60 * 42, false, Math.max(8, terminal - 3), 2)!
const pillLine = model.text
const tone = theme.text.muted // working goal, reduced-color posture not requested — muted like the live TUI
const cardRows = hudCardRows(goal, false, Math.max(8, 40 - 2), terminal)

const mount = async (name: string, cardOpen: boolean) => {
  const setup = await testRender(
    () => (
      <box flexDirection="column" width={terminal} height={cardRows + 1}>
        {/* The card mount: same anchor shape as src/tui.tsx (absolute, zIndex 10, left=0 right=0 probe).
            Painted AFTER the pill would paint it over the pill row — here it is the only claimant. */}
        {cardOpen ? (
          <box position="absolute" top={0} left={0} right={0} height={cardRows} zIndex={10}>
            <HudCard
              goal={goal}
              theme={theme}
              elapsedMs={() => 1000 * 60 * 42}
              nowMs={() => now}
              onClose={() => {}}
              onDetails={() => {}}
              onClear={() => {}}
              onCopyCondition={() => {}}
              onTogglePin={() => {}}
              width={terminal}
            />
          </box>
        ) : (
          <box position="absolute" top={0} left={0} width={terminal} height={cardRows} />
        )}
        {/* The pill mount, gate and all: `<Show when={!cardFor()}>` — the pill never mounts while
            the card is open. */}
        {!cardOpen ? (
          <box position="absolute" top={cardRows} left={0} height={1} paddingLeft={0} flexDirection="row">
            <text fg={tone} wrapMode="none" attributes={TextAttributes.BOLD}>
              {pillLine}
            </text>
          </box>
        ) : (
          <box position="absolute" top={cardRows} left={0} height={1}>
            <text fg={theme.text.faint} wrapMode="none">
              {" "}
            </text>
          </box>
        )}
      </box>
    ),
    { width: terminal, height: cardRows + 1 },
  )
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  console.log(name)
  console.log(frame)
  const painted = frame.split("\n").some((row) => row.includes(pillLine))
  console.log(`pill-in-${cardOpen ? "open-card" : "closed-card"}-frame=${painted ? "yes" : "no"}`)
  await setup.renderer.destroy()
  return painted
}

console.log(`=== slot · terminal ${terminal} · the pill yields to the open card ===`)
await mount("=== slot · card open — the pill is suppressed, the card holds the row ===", true)
await mount("=== slot · card closed — the pill paints, no card under it               ===", false)
process.exit(0)

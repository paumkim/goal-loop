/**
 * Headless render of the compact HUD card — the ambient "jump row" surface. Mounts the real
 * HudCard (not painted mock rows) so the frames stay honest. Not shipped (script/ is not in
 * package.json `files`).
 *
 *   bun --preload @opentui/solid/preload script/render/render-card.tsx
 *
 * Frames: the active goal (terminal 80 -> the 64-cell card at the 80-column floor), the achieved
 * state, the clamp-floor card at width 52 — the case the spend row's degradation ladder exists
 * for (its dollar figure used to clip mid-figure there), three failure-first arms (a not_met
 * streak with the verify-gate reminder, the stuck goal — 3 failed turns in a row, and the loudly
 * failed goal), the freshly armed first-impression arm (the teaching row a stranger sees first:
 * the evaluator hint, painted for a zero-turn goal and first to drop under row pressure), and the
 * impossible arm (rephrase or /goal clear). --mono prints the same arms under reduced color
 * (NO_COLOR set); glyphs demote to ASCII.
 */
import { testRender } from "@opentui/solid"
import { HudCard, type HudCardTheme } from "../../src/hud-card.tsx"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"
import { PALETTE } from "./render-theme.ts"
import { monoFlag, verdicts } from "./render-fixtures.ts"

const usage = "usage: bun --preload @opentui/solid/preload script/render/render-card.tsx [--mono]"
if (process.argv.length === 3 && (process.argv[2] === "--help" || process.argv[2] === "-h")) {
  console.log(usage)
  process.exit(0)
}
if (process.argv.slice(2).filter((arg) => arg === "--mono").length > 1) {
  console.error(usage)
  process.exit(2)
}
for (const arg of process.argv.slice(2)) {
  if (arg !== "--mono") {
    console.error(usage)
    process.exit(2)
  }
}

const mono = monoFlag()
const theme: HudCardTheme = {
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

const now = 1_800_000_000_000
const base: GoalSnapshot = {
  version: 1,
  id: "goal_card",
  sessionID: "ses_card",
  directory: "/tmp/card",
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
  spend: { input: 1_480_000, output: 2_100, reasoning: 0, cacheRead: 739_000, cacheWrite: 0, cost: 0.9 },
  contextSize: 512_000,
  evaluating: false,
  waiting: false,
}
const mount = async (name: string, goal: GoalSnapshot, terminal: number, width?: number) => {
  const setup = await testRender(
    () => (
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
        width={width}
        mono={mono}
      />
    ),
    { width: terminal, height: 12 },
  )
  await setup.renderOnce()
  console.log(mono ? name + " · mono" : name)
  console.log(setup.captureCharFrame())
  await setup.renderer.destroy()
}

const fresh = { ...base, turns: 0, history: [], spend: undefined, contextSize: undefined, reason: undefined }
const streak = verdicts(["not_met", "not_met", "not_met", "met", "not_met", "not_met", "not_met"], now)
await mount("=== card · active goal (terminal 80 -> 64-cell card) ===", base, 80)
await mount("=== card · achieved ===", { ...base, status: "achieved" }, 80)
await mount("=== card · width 52 (clamp floor, spend ladder) ===", base, 64, 52)
await mount("=== card · not_met streak (verify gate reminder) ===", { ...base, history: streak }, 80)
await mount("=== card · stuck on retries (3 failed turns) ===", { ...base, retries: 3 }, 80)
await mount("=== card · failed (loud stop) ===", { ...base, status: "failed", failureLabel: "provider error" }, 80)
await mount("=== card · freshly armed (teaching hint) ===", fresh, 80)
await mount("=== card · judged impossible (rephrase or clear) ===", { ...base, status: "impossible" }, 80)
process.exit(0)

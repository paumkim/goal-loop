/**
 * The pill and the HUD card are ONE accordion surface: the pill is the persistent stripe on the
 * host's jump-to-latest row (the panel's bottom seam while open), and the card expands upward
 * from it — left click toggles the panel, right click opens the dashboard. This suite mounts the
 * real `createHudView` (deps-stubbed) and clicks the real pill: the card paints above the pill
 * row, the caret flips ▴/▾ with the state, and a second click collapses the card while the pill
 * stripe remains. Requires the solid preload (test/bunfig.toml).
 *
 * Kept pin (residual-src-read-test-pins), the only source read left in this file: the breath
 * timer's gate in `mount.tsx` (`if (animated() && motionOk)`, with no card gate) — the breath is
 * observable only through its 600ms wall-clock phase, which a frame capture cannot distinguish.
 * The `render: hud.render` slot wiring pin lives in `tui-hud-width-measure.test.tsx` (consolidated
 * there; no mount-root harness mounts the app root).
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { hudGoal, hudTheme, now } from "./render-fixtures.tsx"

// The real mount, deps-stubbed, inside a 50-wide parent on a 100-wide terminal. The pill and card
// anchor with negative tops relative to the mount origin (pill top={-1}, card
// top={-(1 + cardRows())}), so blank rows above the parent lift the mount origin down the frame —
// in the test root the card would clip above row 0. The stub context tolerates the absent client:
// the work-poll effect simply never fetches.
const mountHud = async () => {
  const goal = hudGoal()
  const hud = createHudView({
    context: { theme: hudTheme, location: undefined, data: { session: { get: () => undefined } }, client: undefined } as unknown as HudViewDeps["context"],
    entries: () => ({ [goal.sessionID]: { goal, receivedAt: now } }),
    now: () => now + 1000 * 60 * 12,
    live: () => goal,
    terminalAcks: () => ({}),
    flashing: () => new Set<string>(),
    activity: () => ({}),
    statusDialogOpen: () => false,
    reducedColor: false,
    openDashboard: () => {},
    copyToClipboard: () => true,
    requestClearGoal: () => {},
    exportDossier: () => {},
  })
  const setup = await testRender(
    () => (
      <box width={100} height={40} flexDirection="column">
        <box height={20}><text>{" "}</text></box>
        <box width={50} height={20} flexDirection="column">
          {hud.render({ sessionID: goal.sessionID })}
        </box>
      </box>
    ),
    { width: 100, height: 40 },
  )
  await setup.renderOnce()
  return { setup, goal }
}

const pillRowOf = (frame: string): number =>
  frame.split("\n").findIndex((row) => row.includes("▴") || row.includes("▾"))

const clickPill = async (setup: Awaited<ReturnType<typeof testRender>>): Promise<void> => {
  const y = pillRowOf(setup.captureCharFrame())
  expect(y).toBeGreaterThanOrEqual(0)
  await setup.mockMouse.click(2, y)
  await setup.renderOnce()
}

describe("the pill is the accordion's persistent stripe (behavioral, real mount)", () => {
  test("closed: the pill paints with a collapsed caret and no card affordances", async () => {
    const { setup } = await mountHud()
    const frame = setup.captureCharFrame()
    expect(pillRowOf(frame)).toBeGreaterThanOrEqual(0)
    expect(frame.split("\n")[pillRowOf(frame)]).toContain("▴")
    expect(frame).toContain("goal active")
    expect(frame).not.toContain("[details]")
    await setup.renderer.destroy()
  })

  test("clicking the pill expands the card above it; clicking again collapses to the stripe", async () => {
    const { setup } = await mountHud()
    await clickPill(setup)
    const open = setup.captureCharFrame()
    const rows = open.replace(/\n+$/, "").split("\n")
    const pillRow = pillRowOf(open)
    const actionsRow = rows.findIndex((row) => row.includes("[details]"))
    expect(actionsRow).toBeGreaterThanOrEqual(0)
    // The card paints ABOVE the pill, and the pill is the panel's bottom seam: the last
    // non-blank row of the frame.
    expect(pillRow).toBeGreaterThan(actionsRow)
    const lastPaintedRow = rows.map((row, index) => (row.trim() ? index : -1)).reduce((a, b) => Math.max(a, b), -1)
    expect(pillRow).toBe(lastPaintedRow)
    expect(rows[pillRow]).toContain("▾")

    await clickPill(setup)
    const closed = setup.captureCharFrame()
    expect(pillRowOf(closed)).toBeGreaterThanOrEqual(0)
    expect(closed.split("\n")[pillRowOf(closed)]).toContain("▴")
    expect(closed).toContain("goal active")
    expect(closed).not.toContain("[details]")
    await setup.renderer.destroy()
  })
})

describe("kept source pin (no behavioral equivalent — see header)", () => {
  const tui = readFileSync(join(import.meta.dir, "../../src/tui/mount.tsx"), "utf8")

  test("the breath timer no longer references the card gate — it advances whenever the goal is alive", () => {
    expect(tui).toMatch(/if \(animated\(\) && motionOk\)/)
    expect(/animated\(\) && !cardFor\(\)/.test(tui)).toBe(false)
  })
})

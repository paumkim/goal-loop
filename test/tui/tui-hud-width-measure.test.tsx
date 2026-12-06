/**
 * The HUD card's mount-width probe (2026-11-17): the card mounts inside the opencode v2 composer,
 * which sits beside the sidebar — not at the terminal's full width. The fix in `src/tui/mount.tsx`
 * measures the outer absolute box (left=0 right=0) instead of useTerminalDimensions(). This suite
 * pins the opentui behavior that fix relies on — so an opentui upgrade that breaks it fails here
 * rather than silently zeroing the card in the host — and, behaviorally, mounts the real
 * `createHudView` inside a narrower parent (width 50) on a 100-wide terminal to prove the card
 * paints at the parent's measured width, never the terminal's. Requires the solid preload
 * (test/bunfig.toml) for the render tests.
 *
 * The slot registration is behavioral here (the `ui.slot` capture), and the disarm-reset seam
 * is unit-tested via `createMountWidthReset` in `tui-app-error-factories.test.ts`.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { hudGoal, hudTheme, now } from "./render-fixtures.tsx"

const PARENT = 100

describe("an absolute left=0 right=0 box (the card's mount-width probe)", () => {
  test("resolves to the parent's width and reports it through onSizeChange after the first layout — never at ref time", async () => {
    const widths: number[] = []
    const refWidths: number[] = []
    const setup = await testRender(
      () => (
        <box width={PARENT} height={5} flexDirection="column">
          <box
            position="absolute"
            top={0}
            left={0}
            right={0}
            height={1}
            ref={(el: any) => {
              refWidths.push(el.width)
              el.onSizeChange = () => {
                if (el.width > 0) widths.push(el.width)
              }
            }}
          >
            <text>x</text>
          </box>
        </box>
      ),
      { width: PARENT + 30, height: 10 },
    )
    await setup.renderOnce()
    // The mount probe fires on the first layout, not at ref time (ref sees width 0) —
    // this is exactly why the card waits for the probe instead of painting at the terminal width.
    expect(refWidths).toEqual([0])
    // onSizeChange keeps reporting after the layout pass rather than only at creation —
    // a sidebar toggle or terminal resize re-snaps the width the same way.
    expect(widths).toEqual([PARENT])
    expect(setup.captureCharFrame()).toContain("x")
    await setup.renderer.destroy()
  })
})

// The real mount, deps-stubbed, inside a 50-wide parent on a 100-wide terminal. The pill and card
// anchor with negative tops relative to the mount origin (pill top={-1}, card
// top={-(1 + cardRows())}), so blank rows above the parent lift the mount origin down the frame —
// in the test root the card would clip above row 0. The stub context tolerates the absent client:
// the work-poll effect simply never fetches.
const mountHudInNarrowParent = async () => {
  const goal = hudGoal()
  const slots: Array<{ readonly append: string; readonly render: unknown }> = []
  const hud = createHudView({
    context: { theme: hudTheme, location: undefined, data: { session: { get: () => undefined } }, client: undefined, ui: { slot: (arg: { append: string; render: unknown }) => { slots.push(arg) } } } as unknown as HudViewDeps["context"],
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
  return { setup, goal, hud, slots }
}

const clickPill = async (setup: Awaited<ReturnType<typeof testRender>>): Promise<void> => {
  const y = setup.captureCharFrame().split("\n").findIndex((row) => row.includes("▴") || row.includes("▾"))
  expect(y).toBeGreaterThanOrEqual(0)
  await setup.mockMouse.click(2, y)
  await setup.renderOnce()
}

describe("the card paints at its mount's measured width, not the terminal's (behavioral)", () => {
  test("opened inside a 50-wide parent on a 100-wide terminal, no row paints past the parent", async () => {
    const { setup, goal } = await mountHudInNarrowParent()
    await clickPill(setup)
    const frame = setup.captureCharFrame()
    // Non-vacuous: the card really painted — only then does the width bound below mean anything.
    expect(frame).toContain("[details]")
    for (const row of frame.split("\n")) {
      expect(row.trimEnd().length).toBeLessThanOrEqual(50)
    }
    // At the parent width the condition truncates with an ellipsis; at the terminal width the
    // whole condition would fit on the row. Either signal alone could pass vacuously; together
    // they pin the measured width as the painted width.
    expect(frame).toContain("iteratio…")
    expect(frame).not.toContain(goal.condition)
    await setup.renderer.destroy()
  })
})

describe("slot registration (behavioral)", () => {
  test("createHudView claims the composer-top slot with its own render", async () => {
    const { setup, hud, slots } = await mountHudInNarrowParent()
    expect(slots).toHaveLength(1)
    expect(slots[0]?.append).toBe("session.composer.top")
    expect(slots[0]?.render).toBe(hud.render)
    await setup.renderer.destroy()
  })
})

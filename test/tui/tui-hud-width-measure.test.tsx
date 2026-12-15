/**
 * The composer stripe's mount-width behavior, kept from the HUD card's mount-width probe: an
 * absolute left=0 right=0 box resolves to the parent's width (not the terminal's) and reports it
 * through onSizeChange after the first layout, never at ref time. The card that motivated the
 * probe was deleted with the goal HUD; the surviving `createHudView` stripe is still mounted
 * through the same slot, so the probe behavior and the slot registration stay pinned. Requires
 * the solid preload (test/bunfig.toml) for the render tests.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { hudTheme } from "./render-fixtures.tsx"

const PARENT = 100

describe("an absolute left=0 right=0 box (the mount-width probe)", () => {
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

// The real mount, deps-stubbed, inside a 50-wide parent on a 100-wide terminal. The stub context
// tolerates the absent client: the work poll simply never fetches.
const mountHudInNarrowParent = async () => {
  const slots: Array<{ readonly append: string; readonly render: unknown }> = []
  const hud = createHudView({
    context: { theme: hudTheme, location: undefined, data: { session: { get: () => undefined } }, client: undefined, ui: { slot: (arg: { append: string; render: unknown }) => { slots.push(arg) } } } as unknown as HudViewDeps["context"],
    activity: () => ({}),
  })
  const setup = await testRender(
    () => (
      <box width={100} height={40} flexDirection="column">
        <box height={20}><text>{" "}</text></box>
        <box width={50} height={20} flexDirection="column">
          {hud.render({ sessionID: "ses_width" })}
        </box>
      </box>
    ),
    { width: 100, height: 40 },
  )
  await setup.renderOnce()
  return { setup, hud, slots }
}

describe("slot registration (behavioral)", () => {
  test("createHudView claims the composer-top slot with its own render", async () => {
    const { setup, hud, slots } = await mountHudInNarrowParent()
    expect(slots).toHaveLength(1)
    expect(slots[0]?.append).toBe("session.composer.top")
    expect(slots[0]?.render).toBe(hud.render)
    await setup.renderer.destroy()
  })
})

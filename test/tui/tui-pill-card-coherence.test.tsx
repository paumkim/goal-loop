/**
 * The stripped ambient mount's public surface. This suite used to prove that the pill and the HUD
 * card were one accordion: the pill as the persistent stripe, the card expanding above it, the
 * caret flipping ▴/▾, and the card's context-menu keyboard arm. The card, the pill chrome and the
 * menu were all deleted with the goal HUD, so those claims are retired. What survives is the mount
 * contract pinned here: `createHudView` claims exactly the composer-top slot with its own render
 * and exposes only `render` and `dispose`. Requires the solid preload (test/bunfig.toml).
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { hudTheme } from "./render-fixtures.tsx"

const mountHud = async () => {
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
          {hud.render({ sessionID: "ses_pill" })}
        </box>
      </box>
    ),
    { width: 100, height: 40 },
  )
  await setup.renderOnce()
  return { setup, hud, slots }
}

describe("the ambient composer mount (behavioral, real mount)", () => {
  test("createHudView claims the composer-top slot with its own render", async () => {
    const { setup, hud, slots } = await mountHud()
    expect(slots).toHaveLength(1)
    expect(slots[0]?.append).toBe("session.composer.top")
    expect(slots[0]?.render).toBe(hud.render)
    await setup.renderer.destroy()
  })

  test("the mount exposes only the render/dispose surface", async () => {
    const { setup, hud } = await mountHud()
    expect(Object.keys(hud).sort()).toEqual(["dispose", "render"])
    expect(setup.captureCharFrame()).not.toContain("goal active")
    await setup.renderer.destroy()
  })
})

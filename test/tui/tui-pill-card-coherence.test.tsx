/**
 * The pill and the HUD card are ONE accordion surface: the pill is the persistent stripe on the
 * host's jump-to-latest row (the panel's bottom seam while open), and the card expands upward
 * from it — left click toggles the panel, right click opens the dashboard. This suite mounts the
 * real `createHudView` (deps-stubbed) and clicks the real pill: the card paints above the pill
 * row, the caret flips ▴/▾ with the state, and a second click collapses the card while the pill
 * stripe remains. Requires the solid preload (test/bunfig.toml).
 *
 * The slot registration and the breath/width-reset seams are behavioral: this suite captures the
 * `ui.slot` call `createHudView` makes, and the breath timer gate is unit-tested via
 * `createBreathTimer` in `tui-app-error-factories.test.ts` (no card gate: it advances whenever
 * the goal is alive).
 *
 * The card's context-menu keyboard arm (↑/↓/Enter) is driven through the real keymap commands for
 * the same reason the pill is clicked for real: the mouse menu is tested against HudCard spies, so
 * only this layer can prove each row id reaches its real action and that a row can never be
 * clickable but Enter-dead (or the reverse).
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { hudGoal, hudTheme, now } from "./render-fixtures.tsx"

// The real mount, deps-stubbed, inside a 50-wide parent on a 100-wide terminal. The pill and card
// anchor with negative tops relative to the mount origin (pill top={-1}, card
// top={-(1 + cardRows())}), so blank rows above the parent lift the mount origin down the frame —
// in the test root the card would clip above row 0. The stub context tolerates the absent client:
// the work-poll effect simply never fetches.
const mountHud = async (overrides: Partial<HudViewDeps> = {}) => {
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
    ...overrides,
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

const captureConsoleError = () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  return {
    logged,
    restore: () => { console.error = original },
    countFor: (text: string) => logged.filter((args) => String(args[0]).includes(text)).length,
  }
}

const pillRowOf = (frame: string): number =>
  frame.split("\n").findIndex((row) => row.includes("▴") || row.includes("▾"))

const clickPill = async (setup: Awaited<ReturnType<typeof testRender>>, button?: 0 | 1 | 2): Promise<void> => {
  const y = pillRowOf(setup.captureCharFrame())
  expect(y).toBeGreaterThanOrEqual(0)
  if (button === undefined) await setup.mockMouse.click(2, y)
  else await setup.mockMouse.click(2, y, button)
  await setup.renderOnce()
}

describe("the pill is the accordion's persistent stripe (behavioral, real mount)", () => {
  test("createHudView claims the composer-top slot with its own render", async () => {
    const { setup, hud, slots } = await mountHud()
    expect(slots).toHaveLength(1)
    expect(slots[0]?.append).toBe("session.composer.top")
    expect(slots[0]?.render).toBe(hud.render)
    await setup.renderer.destroy()
  })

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

describe("pill and menu-activate faults reach the host log (behavioral, real mount)", () => {
  test("a throwing statusDialogOpen on left pill click logs hud toggle failed, not the pill outer catch", async () => {
    const captured = captureConsoleError()
    let setup: Awaited<ReturnType<typeof testRender>> | undefined
    try {
      const mounted = await mountHud({ statusDialogOpen: () => { throw new Error("dialog state gone") } })
      setup = mounted.setup
      await clickPill(mounted.setup)
    } finally {
      captured.restore()
    }
    expect(captured.countFor("goal-loop: hud toggle failed")).toBe(1)
    expect(captured.countFor("hud pill mouse-up failed")).toBe(0)
    await setup?.renderer.destroy()
  })

  test("a throwing openDashboard on right pill click logs hud pill mouse-up failed", async () => {
    const captured = captureConsoleError()
    let setup: Awaited<ReturnType<typeof testRender>> | undefined
    try {
      const mounted = await mountHud({ openDashboard: () => { throw new Error("dashboard gone") } })
      setup = mounted.setup
      await clickPill(mounted.setup, 2)
    } finally {
      captured.restore()
    }
    expect(captured.countFor("goal-loop: hud pill mouse-up failed")).toBe(1)
    expect(captured.countFor("hud toggle failed")).toBe(0)
    await setup?.renderer.destroy()
  })

  test("the menu-activate command logs hud menu activation failed when the entries read throws", async () => {
    const captured = captureConsoleError()
    let setup: Awaited<ReturnType<typeof testRender>> | undefined
    try {
      const failure = new Error("entries gone")
      const mounted = await mountHud({ entries: () => { throw failure } })
      setup = mounted.setup
      const layers: Array<() => { commands?: Array<{ id?: string; run?: () => void }> }> = []
      const fakeKeymap = {
        layer: (factory: () => { commands?: Array<{ id?: string; run?: () => void }> }) => { layers.push(factory); return factory },
      }
      mounted.hud.registerLayers(fakeKeymap as unknown as HudViewDeps["context"]["keymap"])
      mounted.hud.setHudSession(mounted.goal.sessionID)
      const activate = layers.flatMap((factory) => factory().commands ?? []).find((command) => command.id === "goal.hud.menu-activate")
      expect(activate).toBeDefined()
      activate?.run?.()
      expect(captured.countFor("goal-loop: hud menu activation failed")).toBe(1)
      expect(captured.logged.some((args) => args[1] === failure)).toBe(true)
    } finally {
      captured.restore()
    }
    await setup?.renderer.destroy()
  })
})


describe("the HUD context menu keyboard arm (behavioral, real mount)", () => {
  interface MenuCommand {
    readonly id?: string
    readonly enabled?: () => boolean
    readonly run?: () => void
  }
  interface MenuLayer {
    readonly enabled?: () => boolean
    readonly commands?: readonly MenuCommand[]
  }

  const menuSpies = () => {
    const copies: Array<Parameters<HudViewDeps["copyToClipboard"]>> = []
    const exports: Array<Parameters<HudViewDeps["exportDossier"]>> = []
    const clears: Array<Parameters<HudViewDeps["requestClearGoal"]>> = []
    return {
      copies,
      exports,
      clears,
      deps: {
        copyToClipboard: (...args: Parameters<HudViewDeps["copyToClipboard"]>) => { copies.push(args); return true },
        exportDossier: (...args: Parameters<HudViewDeps["exportDossier"]>) => { exports.push(args) },
        requestClearGoal: (...args: Parameters<HudViewDeps["requestClearGoal"]>) => { clears.push(args) },
      } satisfies Partial<HudViewDeps>,
    }
  }

  /** Register the mount's real keymap layers and expose the menu layer plus its three keys. */
  const menuKeys = (hud: ReturnType<typeof createHudView>, sessionID: string | undefined) => {
    const factories: Array<() => MenuLayer> = []
    const fakeKeymap = {
      layer: (factory: () => MenuLayer) => { factories.push(factory); return factory },
    }
    hud.registerLayers(fakeKeymap as unknown as HudViewDeps["context"]["keymap"])
    hud.setHudSession(sessionID)
    const layers = factories.map((factory) => factory())
    const menuLayer = layers.find((layer) => (layer.commands ?? []).some((command) => command.id === "goal.hud.menu-activate"))
    const run = (id: string) => {
      const command = (menuLayer?.commands ?? []).find((candidate) => candidate.id === id)
      expect(command).toBeDefined()
      command!.run!()
    }
    return {
      layerEnabled: () => Boolean(menuLayer?.enabled?.()),
      up: () => run("goal.hud.menu-up"),
      down: () => run("goal.hud.menu-down"),
      activate: () => run("goal.hud.menu-activate"),
    }
  }

  test("enter on the resting row copies the condition scoped to its session", async () => {
    const spies = menuSpies()
    const mounted = await mountHud(spies.deps)
    try {
      menuKeys(mounted.hud, mounted.goal.sessionID).activate()
      expect(spies.copies).toEqual([[mounted.goal.condition, mounted.goal.sessionID, undefined]])
      expect(spies.exports).toEqual([])
      expect(spies.clears).toEqual([])
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })

  test("down reaches the evaluator reason and enter copies it as a reason", async () => {
    const spies = menuSpies()
    const mounted = await mountHud(spies.deps)
    try {
      const keys = menuKeys(mounted.hud, mounted.goal.sessionID)
      keys.down()
      keys.activate()
      expect(spies.copies).toHaveLength(1)
      const [text, sessionID, what] = spies.copies[0]!
      expect(mounted.goal.reason).toBe(text)
      expect(sessionID).toBe(mounted.goal.sessionID)
      expect(what).toBe("reason")
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })

  test("down twice copies the rendered dossier, not a row label", async () => {
    const spies = menuSpies()
    const mounted = await mountHud(spies.deps)
    try {
      const keys = menuKeys(mounted.hud, mounted.goal.sessionID)
      keys.down()
      keys.down()
      keys.activate()
      expect(spies.copies).toHaveLength(1)
      const [text, sessionID, what] = spies.copies[0]!
      expect(sessionID).toBe(mounted.goal.sessionID)
      expect(what).toBe("dossier")
      expect(text).toContain(mounted.goal.condition)
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })

  test("down three times saves the dossier file through its door", async () => {
    const spies = menuSpies()
    const mounted = await mountHud(spies.deps)
    try {
      const keys = menuKeys(mounted.hud, mounted.goal.sessionID)
      keys.down()
      keys.down()
      keys.down()
      keys.activate()
      expect(spies.exports).toHaveLength(1)
      expect(spies.exports[0]![0]).toBe(mounted.goal.sessionID)
      expect(spies.exports[0]![1]).toBe(mounted.goal)
      expect(spies.copies).toEqual([])
      expect(spies.clears).toEqual([])
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })

  test("down four times clears the goal instead of copying", async () => {
    const spies = menuSpies()
    const mounted = await mountHud(spies.deps)
    try {
      const keys = menuKeys(mounted.hud, mounted.goal.sessionID)
      keys.down()
      keys.down()
      keys.down()
      keys.down()
      keys.activate()
      expect(spies.clears).toEqual([[mounted.goal.sessionID]])
      expect(spies.copies).toEqual([])
      expect(spies.exports).toEqual([])
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })

  test("a row disabled by a missing reason is skipped, never activated", async () => {
    const goal = hudGoal({ reason: "" })
    const spies = menuSpies()
    const mounted = await mountHud({
      ...spies.deps,
      entries: () => ({ [goal.sessionID]: { goal, receivedAt: now } }),
      live: () => goal,
    })
    try {
      const keys = menuKeys(mounted.hud, goal.sessionID)
      keys.down()
      keys.activate()
      expect(spies.copies.map(([, , what]) => what)).toEqual(["dossier"])
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })

  test("the menu keys arm only while the menu is open and no dialog owns the screen", async () => {
    let dialogOpen = false
    const mounted = await mountHud({ statusDialogOpen: () => dialogOpen })
    try {
      const keys = menuKeys(mounted.hud, mounted.goal.sessionID)
      expect(keys.layerEnabled()).toBe(false)
      mounted.hud.setContextOpen(true)
      expect(keys.layerEnabled()).toBe(true)
      dialogOpen = true
      expect(keys.layerEnabled()).toBe(false)
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })

  test("with no selected session the arm activates nothing", async () => {
    const spies = menuSpies()
    const mounted = await mountHud(spies.deps)
    try {
      menuKeys(mounted.hud, undefined).activate()
      expect(spies.copies).toEqual([])
      expect(spies.exports).toEqual([])
      expect(spies.clears).toEqual([])
    } finally {
      await mounted.setup.renderer.destroy()
    }
  })
})

/**
 * Harness for the TUI app composition root (src/tui/app.tsx) — the layer above the extracted
 * factories. The real plugin `setup` runs against a fake host context; the slot it registers renders
 * through testRender, and the RPC event pump it starts is fed a real `changed` event. This proves the
 * wiring end to end (host context → pump → snapshot cache → mount → pill), not just the factories.
 * Requires the solid preload (test/bunfig.toml).
 */
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import tuiPlugin from "../../src/tui/app.tsx"
import { hudGoal, hudTheme } from "./render-fixtures.tsx"

/** Let the pump's microtask chain (event → put → signal) settle before the next frame. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Capture what `logUiError` writes to the host log without muting the real console for other tests. */
const captureConsoleError = () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args)
  }
  return {
    logged,
    restore: () => {
      console.error = original
    },
    titles: () => logged.map((args) => String(args[0])),
  }
}

interface SlotArg {
  readonly append: string
  readonly render: (props: { readonly sessionID: string }) => JSX.Element
}

interface ShownDialog {
  readonly render: () => JSX.Element
  readonly onClose: () => void
}

interface Layer {
  readonly mode: string
  readonly enabled?: () => boolean
  readonly commands: readonly { readonly id: string; readonly enabled?: () => boolean }[]
}

type LayerFactory = () => Layer

/** A push-driven async stream: the pump awaits the next event exactly like it awaits the real bus. */
const eventStream = (signal: AbortSignal) => {
  const queue: unknown[] = []
  let wake: (() => void) | undefined
  const resume = () => {
    const waiting = wake
    wake = undefined
    waiting?.()
  }
  return {
    push: (event: unknown) => {
      queue.push(event)
      resume()
    },
    async *iterate(): AsyncGenerator<unknown> {
      while (!signal.aborted) {
        const next = queue.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        await new Promise<void>((resolve) => {
          wake = resolve
          signal.addEventListener("abort", () => resolve(), { once: true })
        })
      }
    },
  }
}

/**
 * The real plugin setup over a fake host context. Every host surface app.tsx touches is a recording
 * stub; nothing reaches a terminal, a network or the repo (the location is a scratch directory).
 */
const createApp = (overrides: { theme?: unknown } = {}) => {
  const directory = mkdtempSync(join(tmpdir(), "goal-app-harness-"))
  const slots: SlotArg[] = []
  const layers: LayerFactory[] = []
  const dataHandlers = new Map<string, (event: unknown) => void>()
  const unsubscribed: string[] = []
  const streams = new Map<string, ReturnType<typeof eventStream>>()
  const pumpSignals: AbortSignal[] = []
  const getCalls: unknown[] = []
  const getLocations: unknown[] = []
  const dialogShows: ShownDialog[] = []
  const dialogSets: unknown[] = []
  let getPayload: unknown = { goal: null }
  let listPayload: unknown = { goals: [] }
  let listError: Error | undefined
  let sessionGet: (sessionID: string) => { location?: { directory: string } } | undefined = () => undefined
  const rpc = {
    get: async (input: unknown, location: unknown) => {
      getCalls.push(input)
      getLocations.push(location)
      return getPayload
    },
    list: async () => {
      if (listError) throw listError
      return listPayload
    },
    status: async () => ({ goal: null }),
    work: async () => ({ work: null }),
    clear: async () => ({ ok: true }),
    events: {
      subscribe: (name: string, options: { readonly signal: AbortSignal }) => {
        const stream = eventStream(options.signal)
        streams.set(name, stream)
        pumpSignals.push(options.signal)
        return stream.iterate()
      },
    },
  }
  const context = {
    client: { rpc: () => rpc },
    data: {
      on: (name: string, handler: (event: unknown) => void) => {
        dataHandlers.set(name, handler)
        return () => {
          unsubscribed.push(name)
        }
      },
      session: { get: (sessionID: string) => sessionGet(sessionID) },
    },
    theme: overrides.theme ?? hudTheme,
    location: { directory },
    ui: {
      slot: (arg: SlotArg) => {
        slots.push(arg)
      },
      toast: { show: () => {} },
      dialog: {
        show: (render: () => JSX.Element, onClose: () => void) => {
          dialogShows.push({ render, onClose })
        },
        set: (options: unknown) => {
          dialogSets.push(options)
        },
        clear: () => {},
        confirm: async () => true,
      },
      tabs: { open: () => {} },
      router: { navigate: () => {}, current: () => ({ type: "session", sessionID: "ses_app" }) },
    },
    keymap: {
      layer: (factory: LayerFactory) => {
        layers.push(factory)
      },
    },
    renderer: { copyToClipboardOSC52: () => true },
    attention: { notify: () => {} },
  }
  const cleanup = tuiPlugin.setup(context as unknown as Parameters<typeof tuiPlugin.setup>[0]) as unknown as () => void
  const dispose = () => {
    cleanup()
    rmSync(directory, { recursive: true, force: true })
  }
  return {
    directory,
    slots,
    layers,
    dataHandlers,
    unsubscribed,
    streams,
    pumpSignals,
    getCalls,
    getLocations,
    dialogShows,
    dialogSets,
    setGetPayload: (value: unknown) => {
      getPayload = value
    },
    setListPayload: (value: unknown) => {
      listPayload = value
    },
    setListError: (error: Error | undefined) => {
      listError = error
    },
    setSessionGet: (get: (sessionID: string) => { location?: { directory: string } } | undefined) => {
      sessionGet = get
    },
    dispose,
  }
}

/** Mount the slot the app registered, exactly as the host would: one render of the slot's function. */
const mountSlot = async (app: ReturnType<typeof createApp>, sessionID = "ses_app") => {
  const slot = app.slots[0]
  if (!slot) throw new Error("the app registered no slot")
  // The pill and card anchor with negative tops relative to the mount origin, so a blank parent
  // above the mount lifts that origin down the frame; at row 0 the pill would clip above the root.
  const setup = await testRender(
    () => (
      <box width={100} height={30} flexDirection="column">
        <box height={10}>
          <text> </text>
        </box>
        <box width={100} height={20} flexDirection="column">
          {slot.render({ sessionID })}
        </box>
      </box>
    ),
    { width: 100, height: 30 },
  )
  await setup.renderOnce()
  return setup
}

const pillFrame = (setup: Awaited<ReturnType<typeof testRender>>): string => setup.captureCharFrame()

const statusDialogLayer = (app: ReturnType<typeof createApp>) =>
  app.layers.map((factory) => factory()).find((layer) => layer.commands.some((command) => command.id.startsWith("goal.status.")))

/** Deliver the one notice that opens the detail dialog, exactly as the RPC pump would, then settle it. */
const openStatusDialog = async (app: ReturnType<typeof createApp>, sessionID = "ses_app") => {
  app.streams.get("notice")?.push({ data: { sessionID, kind: "status", level: "info", title: "Goal active", message: "Goal active: ship it" } })
  await flush()
}

const renderShownDialog = async (shown: ShownDialog) => {
  const setup = await testRender(() => shown.render(), { width: 120, height: 40 })
  await setup.renderOnce()
  return setup
}

/** The esc affordance rides the header row, the one row carrying both `/goal` and `esc`. */
const escCell = (frame: string): { x: number; y: number } | undefined => {
  const lines = frame.split("\n")
  const row = lines.findIndex((line) => line.includes("/goal") && line.includes("esc"))
  if (row < 0) return undefined
  const column = lines[row]!.indexOf("esc")
  return column >= 0 ? { x: column, y: row } : undefined
}

describe("the TUI app composition root wire-up (behavioral, real setup)", () => {
  test("setup claims the composer-top slot and registers the HUD keymap layers inert", () => {
    const app = createApp()
    try {
      expect(app.slots).toHaveLength(1)
      expect(app.slots[0]?.append).toBe("session.composer.top")
      const hudDismiss = app.layers.map((factory) => factory()).find((layer) => layer.commands.some((command) => command.id === "goal.hud.dismiss"))
      expect(hudDismiss?.mode).toBe("global")
      // No card is open, so the Esc layer must not intercept prompt editing.
      expect(hudDismiss?.enabled?.()).toBe(false)
    } finally {
      app.dispose()
    }
  })

  test("a changed event on the RPC pump paints the ambient pill", async () => {
    const app = createApp()
    const setup = await mountSlot(app)
    try {
      expect(pillFrame(setup)).not.toContain("goal active")
      app.streams.get("changed")?.push({ data: { sessionID: "ses_app", goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) } })
      await flush()
      await setup.renderOnce()
      expect(pillFrame(setup)).toContain("goal active")
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("the first view lazily pulls the session snapshot over rpc.get", async () => {
    const app = createApp()
    app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
    const setup = await mountSlot(app)
    try {
      expect(app.getCalls.length).toBeGreaterThan(0)
      expect(app.getCalls[0]).toMatchObject({ sessionID: "ses_app" })
      await flush()
      await setup.renderOnce()
      expect(pillFrame(setup)).toContain("goal active")
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("a status notice opens the detail dialog and enables its keymap layer", async () => {
    const app = createApp()
    try {
      expect(statusDialogLayer(app)?.enabled?.()).toBe(false)
      await openStatusDialog(app)
      expect(app.dialogShows).toHaveLength(1)
      expect(app.dialogSets).toEqual([{ size: "xlarge", centered: true }])
      expect(statusDialogLayer(app)?.enabled?.()).toBe(true)
    } finally {
      app.dispose()
    }
  })

  test("the shown dialog renders the goal and its esc affordance closes it", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      const frame = setup.captureCharFrame()
      expect(frame).toContain("/goal")
      expect(frame).toContain("make every loop iteration visible at a glance")
      const esc = escCell(frame)
      expect(esc).toBeDefined()
      expect(statusDialogLayer(app)?.enabled?.()).toBe(true)
      // The esc cell is a real mouse target: a left click on it closes the modal.
      await setup.mockMouse.click(esc!.x, esc!.y)
      await setup.renderOnce()
      expect(statusDialogLayer(app)?.enabled?.()).toBe(false)
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("the dialog's onClose resets the modal state so the next notice reopens it", async () => {
    const app = createApp()
    try {
      await openStatusDialog(app)
      expect(app.dialogShows).toHaveLength(1)
      expect(statusDialogLayer(app)?.enabled?.()).toBe(true)
      app.dialogShows[0]!.onClose()
      expect(statusDialogLayer(app)?.enabled?.()).toBe(false)
      await openStatusDialog(app)
      expect(app.dialogShows).toHaveLength(2)
      expect(statusDialogLayer(app)?.enabled?.()).toBe(true)
    } finally {
      app.dispose()
    }
  })

  test("an unparseable foreign-goals payload marks elsewhere stale instead of passing it off as fresh", async () => {
    const logged = captureConsoleError()
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      app.setListPayload({ goals: "not an array" })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      expect(setup.captureCharFrame()).toContain("elsewhere unavailable - last known other sessions shown")
      expect(logged.titles().some((title) => title.includes("refresh-others"))).toBe(true)
      await setup.renderer.destroy()
    } finally {
      app.dispose()
      logged.restore()
    }
  })

  test("a rejected foreign-goals list keeps the block but marks it stale and logs the error", async () => {
    const logged = captureConsoleError()
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      app.setListError(new Error("list down"))
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      expect(setup.captureCharFrame()).toContain("elsewhere unavailable - last known other sessions shown")
      const refreshLine = logged.logged.find((args) => String(args[0]).includes("refresh-others"))
      expect(refreshLine?.some((arg) => String(arg).includes("list down"))).toBe(true)
      await setup.renderer.destroy()
    } finally {
      app.dispose()
      logged.restore()
    }
  })

  test("a throwing host session lookup falls back to the plugin location for rpc calls", async () => {
    const app = createApp()
    app.setSessionGet(() => {
      throw new Error("session registry unavailable")
    })
    const setup = await mountSlot(app)
    try {
      await flush()
      expect(app.getLocations[0]).toEqual({ location: { directory: app.directory } })
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("an unrecognized GOAL_LOOP_MIRROR value leaves a trace and keeps the mirror enabled", () => {
    const logged = captureConsoleError()
    const saved = process.env.GOAL_LOOP_MIRROR
    process.env.GOAL_LOOP_MIRROR = "sometimes"
    const app = createApp()
    try {
      expect(logged.titles().some((title) => title.includes("GOAL_LOOP_MIRROR has unrecognized value; mirror remains enabled"))).toBe(true)
    } finally {
      app.dispose()
      if (saved === undefined) delete process.env.GOAL_LOOP_MIRROR
      else process.env.GOAL_LOOP_MIRROR = saved
      logged.restore()
    }
  })

  test("a render-frame exception lands in the dialog's in-panel fallback, never the host's crash banner", async () => {
    const logged = captureConsoleError()
    // The header reads text.base; the fallback paints only warning/muted/faint. A throwing base getter
    // is therefore a render-frame failure the boundary can catch and fall back from.
    const brokenTheme = { ...hudTheme, text: { ...hudTheme.text, get base(): never { throw new Error("theme row missing") } } }
    const app = createApp({ theme: brokenTheme })
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      const frame = setup.captureCharFrame()
      expect(frame).toContain("goal detail failed to render")
      expect(frame).toContain("your session is unaffected")
      expect(logged.titles().some((title) => title.includes("dialog render failed"))).toBe(true)
      await setup.renderer.destroy()
    } finally {
      app.dispose()
      logged.restore()
    }
  })

  test("teardown unsubscribes every host event and aborts the pump streams", async () => {
    const app = createApp()
    const setup = await mountSlot(app)
    await setup.renderer.destroy()
    app.dispose()
    expect([...app.unsubscribed].sort()).toEqual([...app.dataHandlers.keys()].sort())
    expect(app.pumpSignals).toHaveLength(3)
    expect(app.pumpSignals.every((signal) => signal.aborted)).toBe(true)
  })
})

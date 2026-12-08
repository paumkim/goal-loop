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

interface SlotArg {
  readonly append: string
  readonly render: (props: { readonly sessionID: string }) => JSX.Element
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
const createApp = () => {
  const directory = mkdtempSync(join(tmpdir(), "goal-app-harness-"))
  const slots: SlotArg[] = []
  const layers: LayerFactory[] = []
  const dataHandlers = new Map<string, (event: unknown) => void>()
  const unsubscribed: string[] = []
  const streams = new Map<string, ReturnType<typeof eventStream>>()
  const pumpSignals: AbortSignal[] = []
  const getCalls: unknown[] = []
  const dialogShows: unknown[] = []
  const dialogSets: unknown[] = []
  let getPayload: unknown = { goal: null }
  const rpc = {
    get: async (input: unknown) => {
      getCalls.push(input)
      return getPayload
    },
    list: async () => [],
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
      session: { get: () => undefined },
    },
    theme: hudTheme,
    location: { directory },
    ui: {
      slot: (arg: SlotArg) => {
        slots.push(arg)
      },
      toast: { show: () => {} },
      dialog: {
        show: (render: unknown) => {
          dialogShows.push(render)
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
    dialogShows,
    dialogSets,
    setGetPayload: (value: unknown) => {
      getPayload = value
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
      const dialogLayer = () => app.layers.map((factory) => factory()).find((layer) => layer.commands.some((command) => command.id.startsWith("goal.status.")))
      expect(dialogLayer()?.enabled?.()).toBe(false)
      app.streams.get("notice")?.push({ data: { sessionID: "ses_app", kind: "status", level: "info", title: "Goal active", message: "Goal active: ship it" } })
      await flush()
      expect(app.dialogShows).toHaveLength(1)
      expect(app.dialogSets).toEqual([{ size: "xlarge", centered: true }])
      expect(dialogLayer()?.enabled?.()).toBe(true)
    } finally {
      app.dispose()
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

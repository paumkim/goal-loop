/**
 * Harness for the TUI app composition root (src/tui/app.tsx) after the goal HUD retirement. The
 * real plugin `setup` runs against a fake host context; the composer-top slot it registers renders
 * through testRender, and the RPC pumps it starts are fed real `notice` / `tab` events. This pins
 * the surviving wiring end to end: host context → data handlers → activity intent, notice fan-out
 * (toast + attention), tab opening, the bare-stop keymap layer, and teardown. The goal pill, HUD
 * card, status dialog and their keymap layers are retired and deliberately absent from the fake
 * context. Requires the solid preload (test/bunfig.toml).
 */
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import tuiPlugin from "../../src/tui/app.tsx"
import { hudTheme } from "./render-fixtures.tsx"

/** Let the pump's microtask chain (event → handler → signal) settle before the next frame. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

interface SlotArg {
  readonly append: string
  readonly render: (props: { readonly sessionID: string }) => JSX.Element
}

interface ToastOptions {
  readonly title: string
  readonly message: string
  readonly variant?: string
  readonly sessionID?: string
}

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
 * The real plugin setup over a fake host context. Every host surface app.tsx touches is a
 * recording stub; nothing reaches a terminal, a network or the repo (the location is a scratch
 * directory). `keymap` is recorded too: only the bare-stop layer is registered.
 */
const createApp = (overrides: {
  theme?: unknown
  focusedEditor?: () => { id: string; plainText: string; traits?: { status?: string } } | null
  sessionGet?: (sessionID: string) => { location?: { directory: string } } | undefined
  tabsOpen?: (sessionID: string) => void
} = {}) => {
  const directory = mkdtempSync(join(tmpdir(), "goal-app-harness-"))
  const slots: SlotArg[] = []
  const layers: unknown[] = []
  const dataHandlers = new Map<string, (event: unknown) => void>()
  const unsubscribed: string[] = []
  const streams = new Map<string, ReturnType<typeof eventStream>>()
  const pumpSignals: AbortSignal[] = []
  const tabsOpened: string[] = []
  const toasts: ToastOptions[] = []
  const notified: unknown[] = []
  const dispatched: string[] = []
  const stopCalls: Array<[unknown, unknown]> = []
  const rpc = {
    work: async () => ({ work: null }),
    stop: async (input: unknown, at?: unknown) => {
      stopCalls.push([input, at])
      return { stopped: true }
    },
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
    renderer: {
      // The host exposes the focused editor itself, read lazily: the stop command inspects it on submit.
      get currentFocusedEditor() {
        return overrides.focusedEditor?.()
      },
    },
    data: {
      on: (name: string, handler: (event: unknown) => void) => {
        dataHandlers.set(name, handler)
        return () => {
          unsubscribed.push(name)
        }
      },
      session: { get: (sessionID: string) => overrides.sessionGet?.(sessionID) },
    },
    theme: overrides.theme ?? hudTheme,
    location: { directory },
    ui: {
      slot: (arg: SlotArg) => {
        slots.push(arg)
      },
      toast: { show: (options: ToastOptions) => { toasts.push(options) } },
      tabs: {
        open: (sessionID: string) => {
          if (overrides.tabsOpen) overrides.tabsOpen(sessionID)
          else tabsOpened.push(sessionID)
        },
      },
      router: { current: () => ({ type: "session", sessionID: "ses_app" }) },
    },
    keymap: {
      layer: (factory: unknown) => {
        layers.push(factory)
      },
      dispatch: (command: string) => {
        dispatched.push(command)
      },
    },
    attention: { notify: (input: unknown) => { notified.push(input); return Promise.resolve() } },
  }
  const cleanup = tuiPlugin.setup(context as unknown as Parameters<typeof tuiPlugin.setup>[0]) as unknown as () => void
  const dispose = () => {
    cleanup()
    rmSync(directory, { recursive: true, force: true })
  }
  return { directory, slots, layers, dataHandlers, unsubscribed, streams, pumpSignals, tabsOpened, toasts, notified, dispatched, stopCalls, dispose }
}

/** Mount the slot the app registered, exactly as the host would: one render of the slot's function. */
const mountSlot = async (app: ReturnType<typeof createApp>, sessionID = "ses_app") => {
  const slot = app.slots[0]
  if (!slot) throw new Error("the app registered no slot")
  // The stripe anchors with a negative top relative to the mount origin, so a blank parent above
  // the mount lifts that origin down the frame; at row 0 the stripe would clip above the root.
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

const stripeFrame = (setup: Awaited<ReturnType<typeof testRender>>): string => setup.captureCharFrame()

describe("the TUI app composition root wire-up (behavioral, real setup)", () => {
  test("setup claims the composer-top slot and registers only the bare-stop keymap layer", () => {
    const app = createApp()
    try {
      expect(app.slots).toHaveLength(1)
      expect(app.slots[0]?.append).toBe("session.composer.top")
      // The HUD/dialog keymap layers were retired with the goal HUD; the stop control word remains.
      expect(app.layers).toHaveLength(1)
      const layer = (app.layers[0] as () => { priority?: number; commands?: Array<{ id?: string; bind?: unknown }> })()
      expect(layer.priority).toBe(1)
      expect(layer.commands?.map((command) => command.id)).toEqual(["input.submit"])
      expect(layer.commands?.[0]?.bind).toBe(false)
    } finally {
      app.dispose()
    }
  })

  test("tool activity paints the activity word, ignores a signal with no session, and an interruption clears it", async () => {
    const app = createApp()
    const setup = await mountSlot(app)
    try {
      const started = app.dataHandlers.get("session.tool.input.started")
      expect(started).toBeDefined()
      const resting = stripeFrame(setup)
      started?.({ data: { id: "call-1", name: "bash" } }) // no sessionID: the one field the signal guards
      await setup.renderOnce()
      expect(stripeFrame(setup)).toBe(resting)
      started?.({ data: { sessionID: "ses_app", id: "call-1", name: "bash" } })
      await setup.renderOnce()
      expect(stripeFrame(setup)).toContain("running")
      app.dataHandlers.get("session.execution.interrupted")?.({ data: { sessionID: "ses_app" } })
      await setup.renderOnce()
      expect(stripeFrame(setup)).not.toContain("running")
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("every activity signal family paints its word through the real host handlers", async () => {
    const app = createApp()
    const setup = await mountSlot(app)
    const fire = (name: string, data: Record<string, unknown>) => app.dataHandlers.get(name)?.({ data })
    const paints = async (word: string) => {
      await setup.renderOnce()
      expect(stripeFrame(setup)).toContain(word)
    }
    try {
      // A tool's family decides its word; its result retires the call.
      fire("session.tool.input.started", { sessionID: "ses_app", id: "call-1", name: "read" })
      await paints("reading")
      fire("session.tool.success", { sessionID: "ses_app", id: "call-1" })
      await setup.renderOnce()
      expect(stripeFrame(setup)).not.toContain("reading")
      // A progress beat for a call mounted mid-flight falls back to running; a failure leaves its notice.
      fire("session.tool.progress", { sessionID: "ses_app", id: "call-2" })
      await paints("running")
      fire("session.tool.failed", { sessionID: "ses_app", id: "call-2" })
      await paints("failed")
      // Approval is the one human-blocked intent, and replying retires it.
      fire("permission.asked", { sessionID: "ses_app" })
      await paints("approval")
      fire("permission.replied", { sessionID: "ses_app" })
      await setup.renderOnce()
      expect(stripeFrame(setup)).not.toContain("approval")
      // Execution edges own the notice slot: start, success, failure, then interruption clears it.
      fire("session.execution.started", { sessionID: "ses_app" })
      await paints("thinking")
      fire("session.execution.succeeded", { sessionID: "ses_app" })
      await paints("done")
      fire("session.execution.failed", { sessionID: "ses_app" })
      await paints("failed")
      fire("session.execution.interrupted", { sessionID: "ses_app" })
      await setup.renderOnce()
      expect(stripeFrame(setup)).not.toContain("failed")
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("a notice event for the current session reaches the toast sink", async () => {
    const app = createApp()
    try {
      app.streams.get("notice")?.push({ data: { sessionID: "ses_app", kind: "status", level: "info", title: "Goal active", message: "Goal active: ship it" } })
      await flush()
      expect(app.toasts).toHaveLength(1)
      expect(app.toasts[0]?.title).toBe("Goal active")
      expect(app.notified).toHaveLength(0)
    } finally {
      app.dispose()
    }
  })

  test("a failed notice from another session toasts and raises an attention notification", async () => {
    const app = createApp()
    try {
      app.streams.get("notice")?.push({ data: { sessionID: "ses_other", kind: "failed", level: "error", title: "Goal failed", message: "verifier never passed" } })
      await flush()
      expect(app.toasts).toHaveLength(1)
      expect(app.notified).toHaveLength(1)
    } finally {
      app.dispose()
    }
  })

  test("a tab event opens the session in the strip", async () => {
    const app = createApp()
    try {
      app.streams.get("tab")?.push({ data: { sessionID: "ses_tab" } })
      await flush()
      expect(app.tabsOpened).toEqual(["ses_tab"])
    } finally {
      app.dispose()
    }
  })

  test("a render-frame exception lands in the stripe's error boundary instead of escaping", async () => {
    const brokenTheme = { ...hudTheme, text: { ...hudTheme.text, get muted(): never { throw new Error("theme row missing") } } }
    const app = createApp({ theme: brokenTheme })
    const setup = await mountSlot(app)
    try {
      // An unknown tool resolves to the "thinking" intent, whose accent is theme.text.muted.
      app.dataHandlers.get("session.tool.input.started")?.({ data: { sessionID: "ses_app", id: "call-1", name: "mystery" } })
      await setup.renderOnce()
      // The boundary's empty fallback paints no activity text, and the render did not throw.
      expect(stripeFrame(setup)).not.toContain("thinking")
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("teardown unsubscribes every host event and aborts the pump streams", async () => {
    const app = createApp()
    const setup = await mountSlot(app)
    await setup.renderer.destroy()
    app.dispose()
    expect([...app.unsubscribed].sort()).toEqual([...app.dataHandlers.keys()].sort())
    expect(app.pumpSignals).toHaveLength(2)
    expect(app.pumpSignals.every((signal) => signal.aborted)).toBe(true)
  })

  test("the bare-stop command routes the stop RPC through the session location", async () => {
    const location = { directory: "/routed/session" }
    const app = createApp({ focusedEditor: () => ({ id: "", plainText: "stop" }), sessionGet: () => ({ location }) })
    try {
      const layer = (app.layers[0] as () => { commands?: Array<{ run: () => void | false }> })()
      expect(layer.commands?.[0]?.run()).toBeUndefined()
      expect(app.dispatched).toEqual(["prompt.clear"])
      await flush()
      expect(app.stopCalls).toEqual([[{ sessionID: "ses_app" }, { location }]])
      expect(app.toasts).toEqual([
        { title: "Work loop", message: "Stopped. No further wakes.", variant: "success", sessionID: "ses_app" },
      ])
    } finally {
      app.dispose()
    }
  })

  test("a failing session lookup still stops the connected session without a route", async () => {
    const app = createApp({
      focusedEditor: () => ({ id: "", plainText: "stop" }),
      sessionGet: () => {
        throw new Error("routing down")
      },
    })
    try {
      const layer = (app.layers[0] as () => { commands?: Array<{ run: () => void | false }> })()
      expect(layer.commands?.[0]?.run()).toBeUndefined()
      await flush()
      expect(app.stopCalls).toEqual([[{ sessionID: "ses_app" }, undefined]])
    } finally {
      app.dispose()
    }
  })

  test("a tab that fails to open is logged instead of escaping the pump", async () => {
    const logged: string[] = []
    const original = console.error
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "))
    }
    const app = createApp({
      tabsOpen: () => {
        throw new Error("no tab strip")
      },
    })
    try {
      app.streams.get("tab")?.push({ data: { sessionID: "ses_tab" } })
      await flush()
      expect(logged.some((line) => line.includes("open tab failed") && line.includes("no tab strip"))).toBe(true)
    } finally {
      console.error = original
      app.dispose()
    }
  })
})

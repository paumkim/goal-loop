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
import { TextAttributes } from "@opentui/core"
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
  readonly commands: readonly { readonly id: string; readonly enabled?: () => boolean; readonly run?: (input?: string, event?: unknown) => void | false }[]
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
  const copyCalls: string[] = []
  const navigations: unknown[] = []
  const tabsOpened: string[] = []
  const dialogShows: ShownDialog[] = []
  const dialogSets: unknown[] = []
  let getPayload: unknown = { goal: null }
  let getError: Error | undefined
  let listPayload: unknown = { goals: [] }
  let listError: Error | undefined
  let sessionGet: (sessionID: string) => { location?: { directory: string } } | undefined = () => undefined
  const rpc = {
    get: async (input: unknown, location: unknown) => {
      getCalls.push(input)
      getLocations.push(location)
      if (getError) throw getError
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
      tabs: { open: (sessionID: string) => { tabsOpened.push(sessionID) } },
      router: { navigate: (target: unknown) => { navigations.push(target) }, current: () => ({ type: "session", sessionID: "ses_app" }) },
    },
    keymap: {
      layer: (factory: LayerFactory) => {
        layers.push(factory)
      },
    },
    renderer: { copyToClipboardOSC52: (text: string) => { copyCalls.push(text); return true } },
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
    copyCalls,
    navigations,
    tabsOpened,
    dialogShows,
    dialogSets,
    setGetPayload: (value: unknown) => {
      getPayload = value
    },
    setGetError: (error: Error | undefined) => {
      getError = error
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

/** First painted occurrence of `needle`: its row is the y cell, its column the x cell. */
const findIn = (frame: string, needle: string): { x: number; y: number } | undefined => {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y++) {
    const x = lines[y]!.indexOf(needle)
    if (x !== -1) return { x, y }
  }
  return undefined
}

const pillRowOf = (frame: string): number =>
  frame.split("\n").findIndex((row) => row.includes("▴") || row.includes("▾"))

/** Foreign live goals in list order, one per session. */
const foreignGoals = (count: number) =>
  Array.from({ length: count }, (_, index) => hudGoal({ id: `goal_other_${index + 1}`, sessionID: `ses_other_${index + 1}`, status: "active" }))

/** Invoke a command the status layer advertises, exactly as the host's keymap would. */
const runStatusCommand = (app: ReturnType<typeof createApp>, id: string) => {
  const command = statusDialogLayer(app)?.commands.find((candidate) => candidate.id === id)
  if (!command) throw new Error(`no ${id} command on the status layer`)
  command.run?.()
}

describe("the status dialog shell wiring (behavioral, real setup)", () => {
  test("opening the dialog takes down an open HUD card and disarms its Esc layer", async () => {
    const app = createApp()
    app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
    const setup = await mountSlot(app)
    try {
      app.streams.get("changed")?.push({ data: { sessionID: "ses_app", goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) } })
      await flush()
      await setup.renderOnce()
      const pillRow = pillRowOf(pillFrame(setup))
      expect(pillRow).toBeGreaterThanOrEqual(0)
      await setup.mockMouse.click(2, pillRow)
      await setup.renderOnce()
      expect(pillFrame(setup)).toContain("▾") // the card is open
      const dismiss = app.layers.map((factory) => factory()).find((layer) => layer.commands.some((command) => command.id === "goal.hud.dismiss"))
      expect(dismiss?.enabled?.()).toBe(true)
      await openStatusDialog(app)
      await setup.renderOnce()
      // The dialog is the deeper zoom level: the card behind it is redundant chrome, and its
      // priority-100 Esc layer must not compete with the modal's own.
      expect(pillFrame(setup)).toContain("▴")
      expect(dismiss?.enabled?.()).toBe(false)
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("hovering the dialog's esc affordance brightens it", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      const esc = escCell(setup.captureCharFrame())
      expect(esc).toBeDefined()
      const escAttributes = () => setup.captureSpans().lines.flatMap((line) => line.spans).find((span) => span.text === "esc")?.attributes ?? 0
      expect(escAttributes() & TextAttributes.BOLD).toBe(0)
      await setup.mockMouse.moveTo(esc!.x, esc!.y)
      await setup.renderOnce()
      expect(escAttributes() & TextAttributes.BOLD).not.toBe(0)
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("clicking the footer copy button copies the condition and flashes the in-modal ack", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      const copy = findIn(setup.captureCharFrame(), "copy condition")
      expect(copy).toBeDefined()
      await setup.mockMouse.click(copy!.x, copy!.y)
      await setup.renderOnce()
      expect(app.copyCalls).toEqual([hudGoal().condition])
      // Host toasts do not render above the modal, so the footer itself acknowledges the copy.
      expect(setup.captureCharFrame()).toMatch(/(✓|\+) copied/)
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("the r chord copies the evaluator reason scoped to the dialog session", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      runStatusCommand(app, "goal.status.copy-evaluator-reason")
      expect(app.copyCalls).toHaveLength(1)
      expect(app.copyCalls[0]).toBe(hudGoal().reason)
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toMatch(/(✓|\+) copied/)
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("the t chord cycles overview → ledger → dossier and back", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      expect(setup.captureCharFrame()).not.toContain("Goal dossier")
      runStatusCommand(app, "goal.status.view-toggle")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).not.toContain("Goal dossier") // the ledger is a history view
      runStatusCommand(app, "goal.status.view-toggle")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("Goal dossier")
      runStatusCommand(app, "goal.status.view-toggle")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).not.toContain("Goal dossier")
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("the m chord expands and folds the elsewhere block through the same flag as its fold row", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      app.setListPayload({ goals: foreignGoals(6) })
      await openStatusDialog(app)
      await flush()
      const setup = await renderShownDialog(app.dialogShows[0]!)
      expect(setup.captureCharFrame()).toContain("+2 more")
      runStatusCommand(app, "goal.status.elsewhere-more")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("fold to 4")
      runStatusCommand(app, "goal.status.elsewhere-more")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("+2 more")
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("the p chord toggles the pinned condition the footer paints", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      expect(setup.captureCharFrame()).toContain("pin condition")
      runStatusCommand(app, "goal.status.pin")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("unpin condition")
      runStatusCommand(app, "goal.status.pin")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("pin condition")
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("the scroll chords reach the dialog's real scrollbox", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      const setup = await renderShownDialog(app.dialogShows[0]!)
      runStatusCommand(app, "goal.status.view-toggle")
      runStatusCommand(app, "goal.status.view-toggle") // the dossier is the long document
      await setup.renderOnce()
      const top = setup.captureCharFrame()
      expect(top).toContain("Goal dossier")
      expect(top).not.toContain("_goal-loop dossier · source: plugin record")
      runStatusCommand(app, "goal.status.end")
      await setup.renderOnce()
      const bottom = setup.captureCharFrame()
      // The document's tail is only on screen if the chord actually reached the scrollbox.
      expect(bottom).toContain("_goal-loop dossier · source: plugin record")
      expect(bottom).not.toContain("Goal dossier")
      runStatusCommand(app, "goal.status.home")
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("Goal dossier")
      await setup.renderer.destroy()
    } finally {
      app.dispose()
    }
  })

  test("the digit chords route to the matching elsewhere session", async () => {
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      app.setListPayload({ goals: foreignGoals(2) })
      await openStatusDialog(app)
      await flush()
      runStatusCommand(app, "goal.status.transcript-2")
      expect(app.navigations).toEqual([{ type: "session", sessionID: "ses_other_2" }])
      expect(app.tabsOpened).toEqual([])
    } finally {
      app.dispose()
    }
  })

  test("tool activity paints the pill's activity word, ignores a signal with no session, and an interruption clears it", async () => {
    const app = createApp()
    const setup = await mountSlot(app)
    try {
      app.streams.get("changed")?.push({ data: { sessionID: "ses_app", goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) } })
      await flush()
      await setup.renderOnce()
      const started = app.dataHandlers.get("session.tool.input.started")
      expect(started).toBeDefined()
      const resting = pillFrame(setup)
      started?.({ data: { id: "call-1", name: "bash" } }) // no sessionID: the one field noteSignal guards
      await setup.renderOnce()
      expect(pillFrame(setup)).toBe(resting)
      started?.({ data: { sessionID: "ses_app", id: "call-1", name: "bash" } })
      await setup.renderOnce()
      expect(pillFrame(setup)).toContain("running")
      app.dataHandlers.get("session.execution.interrupted")?.({ data: { sessionID: "ses_app" } })
      await setup.renderOnce()
      expect(pillFrame(setup)).not.toContain("running")
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("every activity signal family paints its word through the real host handlers", async () => {
    const app = createApp()
    app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
    const setup = await mountSlot(app)
    const fire = (name: string, data: Record<string, unknown>) => app.dataHandlers.get(name)?.({ data })
    const paints = async (word: string) => {
      await setup.renderOnce()
      expect(pillFrame(setup)).toContain(word)
    }
    try {
      // A tool's family decides its word; its result retires the call.
      fire("session.tool.input.started", { sessionID: "ses_app", id: "call-1", name: "read" })
      await paints("reading")
      fire("session.tool.success", { sessionID: "ses_app", id: "call-1" })
      await setup.renderOnce()
      expect(pillFrame(setup)).not.toContain("reading")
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
      expect(pillFrame(setup)).not.toContain("approval")
      // Execution edges own the notice slot: start, success, failure, then interruption clears it.
      fire("session.execution.started", { sessionID: "ses_app" })
      await paints("thinking")
      fire("session.execution.succeeded", { sessionID: "ses_app" })
      await paints("done")
      fire("session.execution.failed", { sessionID: "ses_app" })
      await paints("failed")
      fire("session.execution.interrupted", { sessionID: "ses_app" })
      await setup.renderOnce()
      expect(pillFrame(setup)).not.toContain("failed")
    } finally {
      await setup.renderer.destroy()
      app.dispose()
    }
  })

  test("a rejected own-snapshot refresh marks the dialog stale until a reopen retries it", async () => {
    const logged = captureConsoleError()
    const app = createApp()
    try {
      app.setGetPayload({ goal: hudGoal({ sessionID: "ses_app", directory: app.directory }) })
      await openStatusDialog(app)
      app.setGetError(new Error("get down"))
      await openStatusDialog(app)
      await flush()
      const stale = await renderShownDialog(app.dialogShows[1]!)
      expect(stale.captureCharFrame()).toContain("snapshot unavailable - showing last known state")
      expect(logged.titles().some((title) => title.includes("dialog notice refresh failed"))).toBe(true)
      // The flag is per-open: a reopen with a healthy RPC clears it instead of stranding the banner.
      app.dialogShows[1]!.onClose()
      app.setGetError(undefined)
      await openStatusDialog(app)
      await flush()
      const fresh = await renderShownDialog(app.dialogShows[2]!)
      expect(fresh.captureCharFrame()).not.toContain("snapshot unavailable")
      await stale.renderer.destroy()
      await fresh.renderer.destroy()
    } finally {
      app.dispose()
      logged.restore()
    }
  })
})

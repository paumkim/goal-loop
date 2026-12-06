/**
 * Behavioral fault tests for the `app.tsx`/`mount.tsx` error closures extracted verbatim into
 * injectable factories in `src/tui/app-helpers.ts`. Each test faults a real injected callback
 * and asserts the exact `logUiError` title on `console.error` (plus the toast/return posture),
 * replacing the positive source-text pins these sites kept in `tui-error-surface.test.ts`.
 */
import { describe, expect, test } from "bun:test"
import {
  contextRowsForGoal,
  createClearGoalRequester,
  createClipboardCopier,
  createCompletionReleaser,
  createDashboardOpener,
  createDossierActionRunner,
  createHostOpeners,
  createHudKeyHandlers,
  createStatusDialogCloser,
  createStatusDialogShower,
  createToaster,
  createBreathTimer,
  createMountWidthReset,
  createWorkLoopPoller,
  type HudLike,
  type ToastOptions,
} from "../../src/tui/app-helpers.ts"
import { TOAST_COPY_MS, TOAST_DIALOG_ERROR_MS, TOAST_ERROR_MS } from "../../src/tui/constants.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"
import type { GoalSnapshotCacheEntry } from "../../src/core/telemetry/entries.ts"
import { BREATH_PHASE_MS } from "../../src/core/ui/hud.ts"

const captureConsoleError = () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  return {
    logged,
    restore: () => { console.error = original },
    titles: () => logged.map((args) => String(args[0])),
    countFor: (text: string) => logged.filter((args) => String(args[0]).includes(text)).length,
  }
}

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

const entryFor = (condition: string, reason?: string): GoalSnapshotCacheEntry =>
  ({ goal: { sessionID: "ses_1", condition, reason } }) as unknown as GoalSnapshotCacheEntry

describe("createToaster", () => {
  test("safeToast swallows a throwing host toast and defaults the variant to info", () => {
    const shown: ToastOptions[] = []
    const { safeToast } = createToaster({ showToast: (options) => { shown.push(options) } })
    safeToast({ title: "heads up", message: "plain" })
    expect(shown).toEqual([{ title: "heads up", message: "plain", variant: "info" }])

    const throwing = createToaster({ showToast: () => { throw new Error("toast host gone") } })
    expect(() => throwing.safeToast({ title: "heads up", message: "plain" })).not.toThrow()
  })

  test("toastError logs the full error but shows only plain text, with the detail prefix when given", () => {
    const captured = captureConsoleError()
    const shown: ToastOptions[] = []
    try {
      const { toastError } = createToaster({ showToast: (options) => { shown.push(options) } })
      const failure = new Error("TypeError: plain failure\n    at frame (host.ts:1:1)")
      toastError("copy failed", failure, "ses_1")
      expect(captured.titles()).toEqual(["goal-loop: copy failed"])
      expect(captured.logged[0]?.[1]).toBe(failure)
      expect(shown).toEqual([{
        title: "copy failed",
        message: "plain failure",
        variant: "error",
        duration: TOAST_ERROR_MS,
        sessionID: "ses_1",
      }])
      expect(shown[0]?.message).not.toContain("at frame")
      expect(shown[0]?.message).not.toContain("TypeError:")

      toastError("copy failed", failure, "ses_1", "report.txt")
      expect(shown[1]?.message).toBe("report.txt: plain failure")
    } finally {
      captured.restore()
    }
  })

  test("toastError still logs when the host toast itself throws", () => {
    const captured = captureConsoleError()
    try {
      const { toastError } = createToaster({ showToast: () => { throw new Error("toast host gone") } })
      expect(() => toastError("copy failed", new Error("clipboard gone"), "ses_1")).not.toThrow()
      expect(captured.countFor("goal-loop: copy failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })
})

describe("createClipboardCopier", () => {
  const harness = (copyOSC52: (text: string) => boolean) => {
    const toasts: ToastOptions[] = []
    const errors: Array<{ title: string; error: unknown; sessionID?: string }> = []
    const copyToClipboard = createClipboardCopier({
      copyOSC52,
      safeToast: (options) => { toasts.push(options) },
      toastError: (title, error, sessionID) => { errors.push({ title, error, sessionID }) },
    })
    return { copyToClipboard, toasts, errors }
  }

  test("a throwing OSC52 copy routes to toastError as copy failed and returns false", () => {
    const failure = new Error("renderer gone")
    const { copyToClipboard, toasts, errors } = harness(() => { throw failure })
    expect(copyToClipboard("text", "ses_1")).toBe(false)
    expect(errors).toEqual([{ title: "copy failed", error: failure, sessionID: "ses_1" }])
    expect(toasts).toEqual([])
  })

  test("a refused copy warns copy unavailable without an error toast and returns false", () => {
    const { copyToClipboard, toasts, errors } = harness(() => false)
    expect(copyToClipboard("text", "ses_1")).toBe(false)
    expect(toasts).toEqual([{
      title: "copy unavailable",
      message: "the terminal refused OSC52 clipboard access",
      variant: "warning",
      duration: TOAST_COPY_MS,
      sessionID: "ses_1",
    }])
    expect(errors).toEqual([])
  })

  test("a successful copy toasts the label for the default and a named target", () => {
    const { copyToClipboard, toasts, errors } = harness(() => true)
    expect(copyToClipboard("text", "ses_1")).toBe(true)
    expect(toasts[0]).toMatchObject({ title: "condition copied", variant: "success", duration: TOAST_COPY_MS })
    expect(copyToClipboard("text", "ses_1", "reason")).toBe(true)
    expect(toasts[1]).toMatchObject({ title: "reason copied", message: "the evaluator's reason is on the clipboard", variant: "success" })
    expect(errors).toEqual([])
  })
})

describe("createClearGoalRequester", () => {
  const harness = (deps: {
    readonly confirm: (options: { title: string; message: string; label: { confirm: string; cancel: string } }) => Promise<boolean | undefined>
    readonly clear: (sessionID: string) => Promise<unknown>
  }) => {
    const toastErrors: Array<{ title: string; error: unknown; sessionID?: string }> = []
    const requestClearGoal = createClearGoalRequester({
      confirm: deps.confirm,
      clear: deps.clear,
      toastError: (title, error, sessionID) => { toastErrors.push({ title, error, sessionID }) },
    })
    return { requestClearGoal, toastErrors }
  }

  test("no session is a noop: neither confirm nor clear runs", async () => {
    const confirmCalls: unknown[] = []
    const clearCalls: string[] = []
    const { requestClearGoal } = harness({
      confirm: (options) => { confirmCalls.push(options); return Promise.resolve(true) },
      clear: (sessionID) => { clearCalls.push(sessionID); return Promise.resolve(undefined) },
    })
    requestClearGoal(undefined)
    await flush()
    expect(confirmCalls).toEqual([])
    expect(clearCalls).toEqual([])
  })

  test("a declined confirmation clears nothing, and the confirm carries the exact copy", async () => {
    const seen: Array<{ title: string; message: string; label: { confirm: string; cancel: string } }> = []
    const clearCalls: string[] = []
    const { requestClearGoal, toastErrors } = harness({
      confirm: (options) => { seen.push(options); return Promise.resolve(false) },
      clear: (sessionID) => { clearCalls.push(sessionID); return Promise.resolve(undefined) },
    })
    requestClearGoal("ses_1")
    await flush()
    expect(seen).toEqual([{
      title: "Clear goal",
      message: "Clear the armed goal and its history? This cannot be undone.",
      label: { confirm: "clear goal", cancel: "keep" },
    }])
    expect(clearCalls).toEqual([])
    expect(toastErrors).toEqual([])
  })

  test("a synchronously throwing confirm fails closed and logs clear confirmation failed", async () => {
    const captured = captureConsoleError()
    const clearCalls: string[] = []
    try {
      const { requestClearGoal } = harness({
        confirm: () => { throw new Error("dialog host gone") },
        clear: (sessionID) => { clearCalls.push(sessionID); return Promise.resolve(undefined) },
      })
      requestClearGoal("ses_1")
      await flush()
      expect(captured.countFor("goal-loop: clear confirmation failed")).toBe(1)
      expect(clearCalls).toEqual([])
    } finally {
      captured.restore()
    }
  })

  test("a rejected confirm fails closed and logs clear confirmation failed", async () => {
    const captured = captureConsoleError()
    const clearCalls: string[] = []
    try {
      const { requestClearGoal } = harness({
        confirm: () => Promise.reject(new Error("dialog dismissed badly")),
        clear: (sessionID) => { clearCalls.push(sessionID); return Promise.resolve(undefined) },
      })
      requestClearGoal("ses_1")
      await flush()
      expect(captured.countFor("goal-loop: clear confirmation failed")).toBe(1)
      expect(clearCalls).toEqual([])
    } finally {
      captured.restore()
    }
  })

  test("a rejected clear after confirmation reports clear failed", async () => {
    const failure = new Error("rpc down")
    const { requestClearGoal, toastErrors } = harness({
      confirm: () => Promise.resolve(true),
      clear: () => Promise.reject(failure),
    })
    requestClearGoal("ses_1")
    await flush()
    expect(toastErrors).toEqual([{ title: "clear failed", error: failure, sessionID: "ses_1" }])
  })

  test("a synchronously throwing clear after confirmation reports clear failed", async () => {
    const failure = new Error("bridge gone")
    const { requestClearGoal, toastErrors } = harness({
      confirm: () => Promise.resolve(true),
      clear: () => { throw failure },
    })
    requestClearGoal("ses_1")
    await flush()
    expect(toastErrors).toEqual([{ title: "clear failed", error: failure, sessionID: "ses_1" }])
  })
})

describe("createDashboardOpener", () => {
  test("a throwing entries read logs open dashboard failed and opens nothing", () => {
    const captured = captureConsoleError()
    const shown: Array<[string, string]> = []
    try {
      const openDashboard = createDashboardOpener({
        entries: () => { throw new Error("signal dead") },
        showStatusDialog: (sessionID, fallback) => { shown.push([sessionID, fallback]) },
      })
      expect(() => openDashboard("ses_1")).not.toThrow()
      expect(captured.countFor("goal-loop: open dashboard failed")).toBe(1)
      expect(shown).toEqual([])
    } finally {
      captured.restore()
    }
  })

  test("no session is a noop that never reads entries", () => {
    const captured = captureConsoleError()
    let reads = 0
    try {
      const openDashboard = createDashboardOpener({
        entries: () => { reads += 1; return {} },
        showStatusDialog: () => {},
      })
      openDashboard(undefined)
      expect(reads).toBe(0)
      expect(captured.logged).toEqual([])
    } finally {
      captured.restore()
    }
  })

  test("the fallback is the cached condition, or goal when there is none", () => {
    const shown: Array<[string, string]> = []
    const showStatusDialog = (sessionID: string, fallback: string) => { shown.push([sessionID, fallback]) }
    createDashboardOpener({ entries: () => ({}), showStatusDialog })("ses_1")
    createDashboardOpener({ entries: () => ({ ses_1: entryFor("ship it") }), showStatusDialog })("ses_1")
    expect(shown).toEqual([["ses_1", "goal"], ["ses_1", "ship it"]])
  })
})

describe("createStatusDialogCloser", () => {
  const harness = (clearDialog: () => void) => {
    const order: string[] = []
    const closeStatusDialog = createStatusDialogCloser({
      clearDialog: () => { order.push("clear"); clearDialog() },
      setOpen: (open) => { order.push(`open:${open}`) },
      setSession: (sessionID) => { order.push(`session:${String(sessionID)}`) },
      resetFindOpen: () => { order.push("find") },
      clearScrollRef: (value) => { order.push(`scroll:${String(value)}`) },
    })
    return { closeStatusDialog, order }
  }

  test("all four resets run in order after a successful clear", () => {
    const { closeStatusDialog, order } = harness(() => {})
    closeStatusDialog()
    expect(order).toEqual(["clear", "open:false", "session:undefined", "find", "scroll:undefined"])
  })

  test("a throwing clear logs and every reset still runs in order", () => {
    const captured = captureConsoleError()
    try {
      const { closeStatusDialog, order } = harness(() => { throw new Error("dialog host gone") })
      expect(() => closeStatusDialog()).not.toThrow()
      expect(captured.countFor("goal-loop: close status dialog failed")).toBe(1)
      expect(order).toEqual(["clear", "open:false", "session:undefined", "find", "scroll:undefined"])
    } finally {
      captured.restore()
    }
  })
})

describe("createHostOpeners", () => {
  test("each opener logs its own exact title when its host op throws", () => {
    const captured = captureConsoleError()
    try {
      const failure = new Error("host gone")
      const openers = createHostOpeners({
        navigateToSession: () => { throw failure },
        openTab: () => { throw failure },
      })
      expect(() => openers.openViewTranscript("ses_1")).not.toThrow()
      expect(() => openers.openTranscript("ses_1")).not.toThrow()
      expect(() => openers.openTab("ses_1")).not.toThrow()
      expect(captured.titles()).toEqual([
        "goal-loop: view transcript failed",
        "goal-loop: open transcript failed",
        "goal-loop: open tab failed",
      ])
    } finally {
      captured.restore()
    }
  })

  test("the happy path reaches the host thunks with the session id", () => {
    const navigated: string[] = []
    const opened: string[] = []
    const openers = createHostOpeners({
      navigateToSession: (sessionID) => { navigated.push(sessionID) },
      openTab: (sessionID) => { opened.push(sessionID) },
    })
    openers.openViewTranscript("ses_1")
    openers.openTranscript("ses_2")
    openers.openTab("ses_3")
    expect(navigated).toEqual(["ses_1", "ses_2"])
    expect(opened).toEqual(["ses_3"])
  })
})

describe("createCompletionReleaser", () => {
  const fakeHud = (initialSession: string | undefined) => {
    const calls: string[] = []
    let session = initialSession
    const hud: HudLike = {
      getHudSession: () => session,
      setHudSession: (sessionID) => { calls.push(`session:${String(sessionID)}`); session = sessionID },
      setContextOpen: (open) => { calls.push(`context:${open}`) },
      setContextIndex: (index) => { calls.push(`index:${index}`) },
      dropPin: (sessionID) => { calls.push(`pin:${String(sessionID)}`) },
    }
    return { hud, calls }
  }

  test("creation does not call the lazy hud thunk (the HUD does not exist yet)", () => {
    const { hud } = fakeHud("ses_1")
    let thunkCalls = 0
    createCompletionReleaser({ hud: () => { thunkCalls += 1; return hud } })
    expect(thunkCalls).toBe(0)
  })

  test("a matching session disarms the HUD session and releases the rest", () => {
    const { hud, calls } = fakeHud("ses_1")
    createCompletionReleaser({ hud: () => hud })("ses_1")
    expect(calls).toEqual(["session:undefined", "context:false", "index:0", "pin:ses_1"])
  })

  test("a non-matching session keeps the HUD session but still releases context and pin", () => {
    const { hud, calls } = fakeHud("ses_other")
    createCompletionReleaser({ hud: () => hud })("ses_1")
    expect(calls).toEqual(["context:false", "index:0", "pin:ses_1"])
  })

  test("a throwing dropPin logs hud completion release failed and does not escape", () => {
    const captured = captureConsoleError()
    try {
      const { hud } = fakeHud("ses_1")
      const faulty: HudLike = { ...hud, dropPin: () => { throw new Error("pin registry gone") } }
      expect(() => createCompletionReleaser({ hud: () => faulty })("ses_1")).not.toThrow()
      expect(captured.countFor("goal-loop: hud completion release failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })

  test("a throwing hud thunk logs hud completion release failed and does not escape", () => {
    const captured = captureConsoleError()
    try {
      const release = createCompletionReleaser({ hud: () => { throw new Error("hud not mounted") } })
      expect(() => release("ses_1")).not.toThrow()
      expect(captured.countFor("goal-loop: hud completion release failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })
})

describe("createDossierActionRunner", () => {
  const goal = { sessionID: "ses_1", condition: "ship it" } as unknown as GoalSnapshot
  const base = {
    currentSession: (): string | undefined => "ses_1",
    live: (): GoalSnapshot | undefined => goal,
    entries: (): Readonly<Record<string, GoalSnapshotCacheEntry>> => ({}),
  }

  test("throws from currentSession, live, entries, and the action each log dossier action failed", () => {
    const captured = captureConsoleError()
    try {
      const noop = () => {}
      createDossierActionRunner({ ...base, currentSession: () => { throw new Error("router gone") } })(noop)
      createDossierActionRunner({ ...base, live: () => { throw new Error("cache gone") } })(noop)
      createDossierActionRunner({ ...base, live: () => undefined, entries: () => { throw new Error("entries gone") } })(noop)
      createDossierActionRunner(base)(() => { throw new Error("action gone") })
      expect(captured.titles()).toEqual([
        "goal-loop: dossier action failed",
        "goal-loop: dossier action failed",
        "goal-loop: dossier action failed",
        "goal-loop: dossier action failed",
      ])
    } finally {
      captured.restore()
    }
  })

  test("the happy fallback passes the entries goal when live has none", () => {
    const seen: Array<[string | undefined, GoalSnapshot | null | undefined]> = []
    const entry = entryFor("from entries")
    createDossierActionRunner({
      currentSession: () => "ses_1",
      live: () => undefined,
      entries: () => ({ ses_1: entry }),
    })((sessionID, resolved) => { seen.push([sessionID, resolved]) })
    expect(seen).toEqual([["ses_1", entry.goal]])
  })
})

describe("createStatusDialogShower", () => {
  test("a throwing inner dialog logs and toasts the plain message", () => {
    const captured = captureConsoleError()
    const toasts: ToastOptions[] = []
    try {
      const failure = new Error("TypeError: dialog broke\n    at frame (host.ts:1:1)")
      const show = createStatusDialogShower({
        showInner: () => { throw failure },
        showToast: (options) => { toasts.push(options) },
      })
      expect(() => show("ses_1", "goal")).not.toThrow()
      expect(captured.countFor("goal-loop: status dialog failed")).toBe(1)
      expect(captured.logged[0]?.[1]).toBe(failure)
      expect(toasts).toEqual([{
        title: "goal plugin error (dialog)",
        message: "dialog broke",
        variant: "error",
        duration: TOAST_DIALOG_ERROR_MS,
      }])
      expect(toasts[0]?.message).not.toContain("at frame")
    } finally {
      captured.restore()
    }
  })

  test("a throwing error toast is swallowed and the log still lands", () => {
    const captured = captureConsoleError()
    try {
      const show = createStatusDialogShower({
        showInner: () => { throw new Error("inner gone") },
        showToast: () => { throw new Error("toast host gone") },
      })
      expect(() => show("ses_1", "goal")).not.toThrow()
      expect(captured.countFor("goal-loop: status dialog failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })

  test("the happy path opens the inner dialog with its arguments", () => {
    const seen: Array<[string, string]> = []
    createStatusDialogShower({
      showInner: (sessionID, fallback) => { seen.push([sessionID, fallback]) },
      showToast: () => {},
    })("ses_1", "goal")
    expect(seen).toEqual([["ses_1", "goal"]])
  })
})

describe("createWorkLoopPoller", () => {
  const harness = () => {
    const state = {
      current: true,
      next: undefined as { work: string | null } | undefined | Error,
      applied: [] as { work: string | null }[],
      ticks: 0,
    }
    const poll = createWorkLoopPoller({
      readWork: async () => {
        if (state.next instanceof Error) throw state.next
        return state.next
      },
      isCurrent: () => state.current,
      applyResult: (result: { work: string | null }) => { state.applied.push(result) },
      markTick: () => { state.ticks += 1 },
    })
    return { state, poll }
  }

  test("the same rejection logs once; a distinct rejection logs again", async () => {
    const captured = captureConsoleError()
    try {
      const { state, poll } = harness()
      state.next = new Error("poll down")
      await poll()
      await poll()
      expect(captured.countFor("goal-loop: work-loop poll failed")).toBe(1)
      state.next = new Error("poll still down, differently")
      await poll()
      expect(captured.countFor("goal-loop: work-loop poll failed")).toBe(2)
      expect(state.applied).toEqual([])
      expect(state.ticks).toBe(0)
    } finally {
      captured.restore()
    }
  })

  test("a successful poll applies, ticks, and clears the dedup memory", async () => {
    const captured = captureConsoleError()
    try {
      const { state, poll } = harness()
      const failure = new Error("poll down")
      state.next = failure
      await poll()
      state.next = { work: "idle" }
      await poll()
      expect(state.applied).toEqual([{ work: "idle" }])
      expect(state.ticks).toBe(1)
      state.next = failure
      await poll()
      // The success cleared the memory, so the identical failure warns again.
      expect(captured.countFor("goal-loop: work-loop poll failed")).toBe(2)
    } finally {
      captured.restore()
    }
  })

  test("a resolution while not current applies nothing and preserves the dedup memory", async () => {
    const captured = captureConsoleError()
    try {
      const { state, poll } = harness()
      const failure = new Error("poll down")
      state.next = failure
      await poll()
      state.current = false
      state.next = { work: "idle" }
      await poll()
      expect(state.applied).toEqual([])
      expect(state.ticks).toBe(0)
      state.current = true
      state.next = failure
      await poll()
      // Still silent: the stale resolution did not clear the memory.
      expect(captured.countFor("goal-loop: work-loop poll failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })

  test("a rejection while not current still logs (the deliberate asymmetry)", async () => {
    const captured = captureConsoleError()
    try {
      const { state, poll } = harness()
      state.current = false
      state.next = new Error("poll down")
      await poll()
      expect(captured.countFor("goal-loop: work-loop poll failed")).toBe(1)
      expect(state.applied).toEqual([])
    } finally {
      captured.restore()
    }
  })

  test("an undefined read is a complete no-op and keeps the dedup memory", async () => {
    const captured = captureConsoleError()
    try {
      const { state, poll } = harness()
      const failure = new Error("poll down")
      state.next = failure
      await poll()
      state.next = undefined
      await poll()
      expect(state.applied).toEqual([])
      expect(state.ticks).toBe(0)
      state.next = failure
      await poll()
      expect(captured.countFor("goal-loop: work-loop poll failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })
})

describe("createHudKeyHandlers", () => {
  const harness = (overrides: {
    readonly contextOpen?: boolean
    readonly setContextOpen?: (open: boolean) => void
    readonly setContextIndex?: (update: number | ((previous: number) => number)) => void
    readonly setHudSession?: (sessionID: string | undefined) => void
  } = {}) => {
    const calls: string[] = []
    const updaters: Array<(previous: number) => number> = []
    const handlers = createHudKeyHandlers({
      contextOpen: () => overrides.contextOpen ?? false,
      setContextOpen: overrides.setContextOpen ?? ((open) => { calls.push(`context:${open}`) }),
      setContextIndex: overrides.setContextIndex ?? ((update) => {
        calls.push(`index:${typeof update === "number" ? update : "updater"}`)
        if (typeof update === "function") updaters.push(update)
      }),
      getHudSession: () => "ses_1",
      setHudSession: overrides.setHudSession ?? ((sessionID) => { calls.push(`session:${String(sessionID)}`) }),
      contextRowsFor: () => [{ enabled: true }, { enabled: true }, { enabled: true }],
    })
    return { handlers, calls, updaters }
  }

  test("dismiss with the menu open collapses it and resets the index", () => {
    const { handlers, calls } = harness({ contextOpen: true })
    handlers.dismiss()
    expect(calls).toEqual(["context:false", "index:0"])
  })

  test("dismiss with the menu closed disarms the HUD session", () => {
    const { handlers, calls } = harness({ contextOpen: false })
    handlers.dismiss()
    expect(calls).toEqual(["session:undefined"])
  })

  test("a throwing setContextOpen in dismiss logs hud key handler failed", () => {
    const captured = captureConsoleError()
    try {
      const { handlers } = harness({
        contextOpen: true,
        setContextOpen: () => { throw new Error("signal dead") },
      })
      expect(() => handlers.dismiss()).not.toThrow()
      expect(captured.countFor("goal-loop: hud key handler failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })

  test("menuUp and menuDown step through the updater over the context rows", () => {
    const { handlers, updaters } = harness()
    handlers.menuUp()
    handlers.menuDown()
    expect(updaters).toHaveLength(2)
    expect(updaters[0]?.(1)).toBe(0)
    expect(updaters[1]?.(0)).toBe(1)
  })

  test("a throwing setContextIndex in menuUp logs hud key handler failed", () => {
    const captured = captureConsoleError()
    try {
      const { handlers } = harness({
        setContextIndex: () => { throw new Error("signal dead") },
      })
      expect(() => handlers.menuUp()).not.toThrow()
      expect(captured.countFor("goal-loop: hud key handler failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })

  test("a throwing setContextIndex in menuDown logs hud key handler failed", () => {
    const captured = captureConsoleError()
    try {
      const { handlers } = harness({
        setContextIndex: () => { throw new Error("signal dead") },
      })
      expect(() => handlers.menuDown()).not.toThrow()
      expect(captured.countFor("goal-loop: hud key handler failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })
})

describe("contextRowsForGoal", () => {
  const row = (rows: ReturnType<typeof contextRowsForGoal>, id: string) => rows.find((candidate) => candidate.id === id)

  test("a nullish goal disables the reason and dossier rows", () => {
    const rows = contextRowsForGoal(undefined)
    expect(row(rows, "copy-condition")?.enabled).toBe(true)
    expect(row(rows, "copy-reason")?.enabled).toBe(false)
    expect(row(rows, "copy-dossier")?.enabled).toBe(false)
    expect(row(rows, "save-dossier")?.enabled).toBe(false)
    expect(contextRowsForGoal(null).map((candidate) => candidate.enabled)).toEqual(rows.map((candidate) => candidate.enabled))
  })

  test("a goal without a reason enables the dossier rows only", () => {
    const rows = contextRowsForGoal({ condition: "ship it" } as unknown as GoalSnapshot)
    expect(row(rows, "copy-reason")?.enabled).toBe(false)
    expect(row(rows, "copy-dossier")?.enabled).toBe(true)
    expect(row(rows, "save-dossier")?.enabled).toBe(true)
  })

  test("a goal with a reason enables both", () => {
    const rows = contextRowsForGoal({ condition: "ship it", reason: "close" } as unknown as GoalSnapshot)
    expect(row(rows, "copy-reason")?.enabled).toBe(true)
    expect(row(rows, "copy-dossier")?.enabled).toBe(true)
  })
})

describe("createBreathTimer", () => {
  const harness = (overrides: { readonly animated?: boolean; readonly motionOk?: boolean } = {}) => {
    let phase = 0
    let tick: (() => void) | undefined
    let startedWith: number | undefined
    const cleaned: Array<() => void> = []
    const stopped: unknown[] = []
    const timer = { id: "breath-timer" }
    const body = createBreathTimer({
      animated: () => overrides.animated ?? true,
      motionOk: overrides.motionOk ?? true,
      setPhase: (update) => { phase = typeof update === "function" ? update(phase) : update },
      startTimer: (callback, ms) => { tick = callback; startedWith = ms; return timer as unknown as ReturnType<typeof setInterval> },
      stopTimer: (value) => { stopped.push(value) },
      registerCleanup: (cleanup) => { cleaned.push(cleanup) },
    })
    return { body, get phase() { return phase }, get tick() { return tick }, get startedWith() { return startedWith }, cleaned, stopped, timer }
  }

  test("animated with motion runs the breath tick on the phase interval and cycles mod 4", () => {
    const h = harness()
    h.body()
    expect(h.startedWith).toBe(BREATH_PHASE_MS)
    expect(h.tick).toBeDefined()
    h.tick?.()
    expect(h.phase).toBe(1)
    h.tick?.()
    h.tick?.()
    h.tick?.()
    expect(h.phase).toBe(0)
  })

  test("the registered cleanup stops the started timer", () => {
    const h = harness()
    h.body()
    expect(h.cleaned).toHaveLength(1)
    h.cleaned[0]?.()
    expect(h.stopped).toEqual([h.timer])
  })

  test("not animated rests the phase at 0 and starts no timer, regardless of card state", () => {
    const h = harness({ animated: false })
    h.body()
    expect(h.phase).toBe(0)
    expect(h.tick).toBeUndefined()
    expect(h.cleaned).toHaveLength(0)
  })

  test("reduced motion rests the phase at 0 and starts no timer", () => {
    const h = harness({ motionOk: false })
    h.body()
    expect(h.phase).toBe(0)
    expect(h.tick).toBeUndefined()
  })
})

describe("createMountWidthReset", () => {
  test("disarmed card drops the measured width", () => {
    const resets: Array<undefined> = []
    createMountWidthReset({ cardArmed: () => undefined, reset: (value) => { resets.push(value) } })()
    expect(resets).toEqual([undefined])
  })

  test("armed card keeps the measured width", () => {
    const resets: Array<undefined> = []
    createMountWidthReset({ cardArmed: () => "ses_1", reset: (value) => { resets.push(value) } })()
    expect(resets).toEqual([])
  })
})

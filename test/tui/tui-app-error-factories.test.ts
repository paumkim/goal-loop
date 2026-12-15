/**
 * Behavioral fault tests for the surviving injectable factories in `src/tui/app-helpers.ts`:
 * `createToaster` and the work-loop poller. The HUD, dialog, clipboard, dossier and refresh
 * factories were deleted with the goal machinery, so their suites are retired; the guard at the
 * bottom pins that they cannot reappear while the surviving helpers stay exported.
 */
import { describe, expect, test } from "bun:test"
import {
  createToaster,
  createWorkLoopPoller,
  type ToastOptions,
} from "../../src/tui/app-helpers.ts"
import * as Helpers from "../../src/tui/app-helpers.ts"
import { TOAST_ERROR_MS } from "../../src/tui/constants.ts"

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

describe("retired app helpers", () => {
  test("the HUD/dialog/refresh factories are gone while the work-loop factories survive", () => {
    const exported = Object.keys(Helpers)
    for (const name of [
      "contextRowsForGoal",
      "createClearGoalRequester",
      "createClipboardCopier",
      "createCompletionReleaser",
      "createDashboardOpener",
      "createDossierActionRunner",
      "createHostOpeners",
      "createHudKeyHandlers",
      "createStatusDialogCloser",
      "createStatusDialogShower",
      "createBreathTimer",
      "createMountWidthReset",
    ]) {
      expect(exported, `app-helpers exports ${name}`).not.toContain(name)
    }
    expect(typeof Helpers.createToaster).toBe("function")
    expect(typeof Helpers.createWorkLoopPoller).toBe("function")
    expect(typeof Helpers.createTimerBookkeeping).toBe("function")
    expect(typeof Helpers.logUiError).toBe("function")
  })
})

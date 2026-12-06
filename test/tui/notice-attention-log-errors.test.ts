/**
 * The attention notify is the only signal that reaches a blurred, away user when a goal is
 * achieved or fails. Its failures used to fold to a silent `.catch(() => {})` (and a silent
 * sync catch): no sound, no OS notification, and no trace in the host log. Both failure modes
 * must reach logUiError (console.error here) without breaking the toast that already landed.
 */
import { describe, expect, test } from "bun:test"
import { createNotices } from "../../src/tui/notices.ts"
import type { Notice } from "../../src/core/foundation/types.ts"

const achievedNotice: Notice = {
  sessionID: "ses_other",
  kind: "achieved",
  level: "success",
  title: "Goal achieved",
  message: "condition met",
}

interface Harness {
  readonly errors: string[]
  readonly toasts: Array<{ title?: string; message?: string }>
  readonly notifyCalls: number[]
  readonly onNotice: (notice: Notice) => void
  /** Restore console.error; call only after pending notify promises have settled. */
  readonly dispose: () => void
}

function harness(notify: (input: unknown) => Promise<unknown>, showStatusDialog: () => void = () => {}): Harness {
  const errors: string[] = []
  const toasts: Array<{ title?: string; message?: string }> = []
  const notifyCalls: number[] = []
  const originalError = console.error
  console.error = (...args: unknown[]): void => {
    errors.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "))
  }
  const { onNotice } = createNotices({
    showStatusDialog,
    // The notice is for another session: "achieved" is attention-worthy regardless of the current tab.
    currentSession: () => "ses_current",
    safeToast: (options) => {
      toasts.push(options)
    },
    notify: (input) => {
      notifyCalls.push(1)
      return notify(input)
    },
    sessionTitle: () => undefined,
  })
  return {
    errors,
    toasts,
    notifyCalls,
    // Console capture stays installed until dispose(): a rejected notify logs from a
    // later microtask, after onNotice has already returned.
    onNotice,
    dispose: () => {
      console.error = originalError
    },
  }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe("notice attention notify failures", () => {
  test("a rejected notify is logged and the toast still lands", async () => {
    const delivery = harness(() => Promise.reject(new Error("attention subsystem detached")))
    delivery.onNotice(achievedNotice)
    await flushMicrotasks()
    delivery.dispose()
    expect(delivery.toasts).toHaveLength(1)
    expect(delivery.errors.some((line) => line.includes("notice attention notify failed"))).toBe(true)
    expect(delivery.errors.some((line) => line.includes("attention subsystem detached"))).toBe(true)
  })

  test("a synchronously throwing notify is logged and does not escape onNotice", () => {
    const delivery = harness(() => {
      throw new Error("renderer gone")
    })
    expect(() => delivery.onNotice(achievedNotice)).not.toThrow()
    delivery.dispose()
    expect(delivery.toasts).toHaveLength(1)
    expect(delivery.errors.some((line) => line.includes("notice attention notify failed"))).toBe(true)
    expect(delivery.errors.some((line) => line.includes("renderer gone"))).toBe(true)
  })

  test("a successful notify logs nothing", async () => {
    const delivery = harness(() => Promise.resolve(undefined))
    delivery.onNotice(achievedNotice)
    await flushMicrotasks()
    delivery.dispose()
    expect(delivery.notifyCalls).toHaveLength(1)
    expect(delivery.errors).toEqual([])
  })

  test("a throwing status-dialog open is logged as notice handler failed and toasted as see-logs", () => {
    // The catch's toast literally says "see logs", so its catch must actually log — fault the
    // dialog open on a kind:"status" notice and both halves of that contract must land.
    const delivery = harness(
      () => Promise.resolve(undefined),
      () => { throw new Error("dialog host gone") },
    )
    expect(() => delivery.onNotice({ sessionID: "ses_current", kind: "status", level: "info", title: "Goal active", message: "Goal active: ship it" })).not.toThrow()
    delivery.dispose()
    expect(delivery.errors.some((line) => line.includes("goal-loop: notice handler failed"))).toBe(true)
    expect(delivery.errors.some((line) => line.includes("dialog host gone"))).toBe(true)
    expect(delivery.toasts).toHaveLength(1)
    expect(delivery.toasts[0]).toMatchObject({ title: "goal plugin notice handler failed", message: "see logs", variant: "error" })
  })

  test("a foreign non-attention notice never notifies and logs nothing", async () => {
    const delivery = harness(() => Promise.reject(new Error("must not be called")))
    delivery.onNotice({ ...achievedNotice, kind: "retry", level: "info", title: "Retrying" })
    await flushMicrotasks()
    delivery.dispose()
    expect(delivery.notifyCalls).toEqual([])
    expect(delivery.errors).toEqual([])
  })
})

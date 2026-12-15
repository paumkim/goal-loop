/**
 * The attention notify is the only signal that reaches a blurred, away user when a goal fails or a
 * turn errors. Its failures used to fold to a silent `.catch(() => {})` (and a silent sync catch):
 * no sound, no OS notification, and no trace in the host log. Both failure modes must reach
 * logUiError (console.error here) without breaking the toast that already landed.
 */
import { describe, expect, test } from "bun:test"
import { createNotices } from "../../src/tui/notices.ts"
import type { Notice } from "../../src/core/foundation/types.ts"

// A failed notice from another session is attention-worthy: it must toast and notify even when
// the user is looking at a different tab.
const failedNotice: Notice = {
  sessionID: "ses_other",
  kind: "failed",
  level: "error",
  title: "Goal failed",
  message: "verifier never passed",
}

interface Harness {
  readonly errors: string[]
  readonly toasts: Array<{ title?: string; message?: string }>
  readonly notifyCalls: number[]
  readonly onNotice: (notice: Notice) => void
  /** Restore console.error; call only after pending notify promises have settled. */
  readonly dispose: () => void
}

function harness(notify: (input: unknown) => Promise<unknown>): Harness {
  const errors: string[] = []
  const toasts: Array<{ title?: string; message?: string }> = []
  const notifyCalls: number[] = []
  const originalError = console.error
  console.error = (...args: unknown[]): void => {
    errors.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "))
  }
  const { onNotice } = createNotices({
    currentSession: () => "ses_current",
    safeToast: (options) => {
      toasts.push(options)
    },
    notify: (input) => {
      notifyCalls.push(1)
      return notify(input)
    },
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
    delivery.onNotice(failedNotice)
    await flushMicrotasks()
    delivery.dispose()
    expect(delivery.toasts).toHaveLength(1)
    expect(delivery.errors.some((line) => line.includes("notice attention notify failed") && line.includes("attention subsystem detached"))).toBe(true)
  })

  test("a synchronously throwing notify is logged and does not escape onNotice", async () => {
    const delivery = harness(() => {
      throw new Error("renderer gone")
    })
    expect(() => delivery.onNotice(failedNotice)).not.toThrow()
    delivery.dispose()
    expect(delivery.toasts).toHaveLength(1)
    expect(delivery.errors.some((line) => line.includes("notice attention notify failed") && line.includes("renderer gone"))).toBe(true)
  })

  test("a successful notify logs nothing", async () => {
    const delivery = harness(() => Promise.resolve(undefined))
    delivery.onNotice(failedNotice)
    await flushMicrotasks()
    delivery.dispose()
    expect(delivery.notifyCalls).toHaveLength(1)
    expect(delivery.errors).toEqual([])
  })

  test("a routine notice from another session stays quiet: no toast, no notify", async () => {
    const delivery = harness(() => Promise.resolve(undefined))
    delivery.onNotice({ sessionID: "ses_other", kind: "status", level: "info", title: "Goal active", message: "Goal active: ship it" })
    await flushMicrotasks()
    delivery.dispose()
    expect(delivery.toasts).toHaveLength(0)
    expect(delivery.notifyCalls).toHaveLength(0)
  })
})

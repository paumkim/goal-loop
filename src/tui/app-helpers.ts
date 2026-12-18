/**
 * Non-JSX helpers for the TUI plugin in `app.tsx`: setup-scope timer/disposer bookkeeping, the shared
 * error logger, the toast pair and the one-second work-loop poller. Pure of the plugin's reactive state
 * and of JSX, so they live beside `app.tsx` rather than inside it.
 */
import { errorSignature } from "../core/errors/index.ts"
import { withFileSink } from "../core/telemetry/file-log.ts"
import type { Logger } from "../runtime/ports.ts"
import { TOAST_ERROR_MS } from "./constants.ts"
import { userFacingError } from "./error.ts"

/**
 * Setup-scope timer and disposer bookkeeping: one owner for the per-session intent fades and the
 * host tool-event subscriptions. The callbacks stay at their call sites — only the scheduling,
 * tracking and teardown move here.
 */
export const createTimerBookkeeping = () => {
  const intentTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const disposers: Array<() => void> = []
  const cancelIntentTimer = (sessionID: string): void => {
    const pending = intentTimers.get(sessionID)
    if (pending !== undefined) clearTimeout(pending)
    intentTimers.delete(sessionID)
  }
  return {
    /** Restart one session's notice-fade timer; the expiry callback is the caller's signal update. */
    noteIntent: (sessionID: string, ms: number, onExpire: () => void): void => {
      cancelIntentTimer(sessionID)
      intentTimers.set(sessionID, setTimeout(() => {
        intentTimers.delete(sessionID)
        onExpire()
      }, ms))
    },
    /** Cancel one session's pending notice fade without firing it (an interrupted turn clears state outright). */
    clearIntent: cancelIntentTimer,
    trackDisposers: (...next: Array<() => void>): void => {
      disposers.push(...next)
    },
    dispose: (): void => {
      for (const dispose of disposers) dispose()
      for (const pending of intentTimers.values()) clearTimeout(pending)
      intentTimers.clear()
    },
  }
}

/**
 * The opt-in file sink for UI log lines, the same `GOAL_LOOP_LOG_FILE` contract the server logger
 * gets through `withFileSink`: the host swallows console output, so without it an operator
 * debugging the TUI has nothing to read. Only the sink's own write-failure warning is echoed to
 * the console; the line itself is already printed by the caller.
 */
const uiFileSink = (): Logger | undefined => {
  const file = process.env.GOAL_LOOP_LOG_FILE
  if (file === undefined || file.trim() === "") return undefined
  const quiet: Logger = {
    info: () => {},
    warn: (message, extra) => console.warn(`goal-loop: ${message}`, extra),
    error: () => {},
  }
  return withFileSink(quiet, file)
}

/**
 * Keep the full error — stack included — in the host log, while only `userFacingError()` text reaches
 * the user. The line is mirrored to `GOAL_LOOP_LOG_FILE` when set. Both writes are best-effort: a
 * broken console or file sink must never take the UI down.
 */
export const logUiError = (where: string, error: unknown): void => {
  try {
    console.error(`goal-loop: ${where}`, error)
  } catch {
    // Logging must never take the UI down.
  }
  try {
    uiFileSink()?.error(where, { error: errorSignature(error) })
  } catch {
    // The file sink is best-effort too.
  }
}

/** The one toast shape every TUI error surface paints through; the host's `ui.toast.show` sink is injected per factory. */
export interface ToastOptions {
  readonly title: string
  readonly message: string
  readonly variant?: "info" | "success" | "warning" | "error"
  readonly sessionID?: string
  readonly duration?: number
}

/**
 * The toast pair every `app.tsx` setup closure shared: `safeToast` never lets a toast failure take
 * the plugin down, and `toastError` is the one home for a failed-action toast — the full error goes
 * to the host log (stack included), the toast body carries only plain-language text with the
 * operation in its title. `detail` adds the target (a directory or file name) without dumping the
 * thrown raw system message.
 */
export const createToaster = (deps: {
  readonly showToast: (options: ToastOptions) => void
}): {
  readonly safeToast: (options: ToastOptions) => void
  readonly toastError: (title: string, error: unknown, sessionID?: string, detail?: string) => void
} => {
  const safeToast = (options: ToastOptions): void => {
    try {
      deps.showToast({ ...options, variant: options.variant ?? "info" })
    } catch {
      // Never let a toast failure take the plugin down with it.
    }
  }
  const toastError = (title: string, error: unknown, sessionID?: string, detail?: string): void => {
    logUiError(title, error)
    safeToast({
      title,
      message: detail ? `${detail}: ${userFacingError(error)}` : userFacingError(error),
      variant: "error",
      duration: TOAST_ERROR_MS,
      sessionID,
    })
  }
  return { safeToast, toastError }
}

/**
 * The one-second work-loop poll, with its dedup memory: a failed read keeps the last paint, but
 * a poll that fails every second must still leave a trace — once per distinct failure, or the
 * host log floods at the poll cadence; a successful read clears the memory so a later, identical
 * failure warns again. The asymmetry is the contract: a rejection logs regardless of whether the
 * mount is still current (the failure is real either way), while a resolution landing after the
 * mount moved on applies nothing and clears nothing. An `undefined` result is the caller's
 * "no RPC here" early exit and is a complete no-op.
 */
export const createWorkLoopPoller = <Result>(deps: {
  readonly readWork: () => Promise<Result | undefined>
  readonly isCurrent: () => boolean
  readonly applyResult: (result: Result) => void
  readonly markTick: () => void
}): (() => Promise<void>) => {
  let lastWorkPollError: string | undefined
  return async (): Promise<void> => {
    try {
      const result = await deps.readWork()
      if (result === undefined) return
      if (!deps.isCurrent()) return
      lastWorkPollError = undefined
      deps.applyResult(result)
      deps.markTick()
    } catch (error) {
      const signature = errorSignature(error)
      if (signature !== lastWorkPollError) {
        lastWorkPollError = signature
        logUiError("work-loop poll failed", error)
      }
    }
  }
}

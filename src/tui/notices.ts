/**
 * Notice delivery for the TUI: the toast fan-out for a notice that arrives over RPC and the host's
 * best-effort attention notification for one that matters while the user is elsewhere.
 *
 * A toast fades in seconds and the transcript scrolls away, so the notices that already arrive over
 * RPC are surfaced here rather than left to the host's own chrome.
 */
import type { Notice } from "../core/foundation/types.ts"
import { TOAST_NOTICE_MS, TOAST_WARNING_MS } from "./constants.ts"
import { logUiError } from "./app-helpers.ts"

// Kinds that must reach the user even when the notice belongs to another session: a failed or errored
// turn is the exact thing a worker needs to see from another tab. Level alone cannot decide:
// status/info notices from peers stay quiet.
const ATTENTION_KINDS: ReadonlySet<string> = new Set(["failed", "error"])

interface ToastOptions {
  readonly title: string
  readonly message: string
  readonly variant?: "info" | "success" | "warning" | "error"
  readonly sessionID?: string
  readonly duration?: number
}

export interface NoticesDeps {
  readonly currentSession: () => string | undefined
  readonly safeToast: (options: ToastOptions) => void
  /** The host's best-effort OS notification for an attention-worthy notice. */
  readonly notify: (input: { title: string; message: string; notification: { when: "blurred" }; sound: { name: "done" | "error"; when: "blurred" } }) => Promise<unknown>
}

export const createNotices = (deps: NoticesDeps) => {
  const onNotice = (notice: Notice) => {
    try {
      onNoticeInner(notice)
    } catch (error) {
      logUiError("notice handler failed", error)
      deps.safeToast({ title: "goal-loop notice handler failed", message: "see logs", variant: "error", duration: TOAST_WARNING_MS })
    }
  }
  const onNoticeInner = (notice: Notice) => {
    const here = deps.currentSession() === notice.sessionID
    const important = ATTENTION_KINDS.has(notice.kind) || notice.level === "error"
    if (!here && !important) return
    // Passing sessionID lets the host offer an "Open" action when the notice belongs to a session family
    // that is not currently open.
    deps.safeToast({
      title: notice.title,
      message: notice.message,
      variant: notice.level,
      sessionID: notice.sessionID,
      duration: notice.level === "error" || notice.level === "warning" ? TOAST_WARNING_MS : TOAST_NOTICE_MS,
    })
    if (!important) return
    try {
      // Best-effort like the toast: a host-side notify failure must never surface as an unhandled
      // rejection, and must not vanish either — log it (fenced inside logUiError) and move on.
      void deps.notify({
        title: `OpenCode \u00B7 ${notice.title}`,
        message: notice.message,
        notification: { when: "blurred" },
        sound: { name: notice.level === "success" ? "done" : "error", when: "blurred" },
      }).catch((error) => logUiError("notice attention notify failed", error))
    } catch (error) {
      logUiError("notice attention notify failed", error)
    }
  }
  return { onNotice }
}

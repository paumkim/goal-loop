/**
 * Notice delivery for the TUI: the persistent per-session trail the dialog paints, the toast/attention
 * fan-out for a `/goal` (or palette) response, and the session-title lookup the trail and foreign block
 * use. Extracted from `app.tsx` so the composition root only wires the RPC list subscription, the dialog
 * opener and the toast sink.
 *
 * A toast fades in seconds and the transcript scrolls away, so judge-reply failures and retry/queue/steer
 * notices used to be impossible to recall. The trail is a bounded, TUI-local tail of the notices that
 * already arrive over RPC — absent in headless renders, so no pinned frame changes.
 */
import { createSignal } from "solid-js"
import { goalGlyph } from "../core/ui/format.ts"
import { motionDisabled } from "../core/ui/hud.ts"
import type { Notice } from "../core/foundation/types.ts"
import { TOAST_NOTICE_MS, TOAST_WARNING_MS } from "./constants.ts"
import { logUiError } from "./app-helpers.ts"

// A judge-reply failure arrives as kind "error" (the hooks emitter), not as a terminal verdict. Without it
// here, that notice was dropped for every session except the current one — the exact failure a worker needs
// to see from another tab. Level alone cannot decide: status/info notices from peers stay quiet.
const ATTENTION_KINDS: ReadonlySet<string> = new Set(["achieved", "impossible", "failed", "paused", "error"])
const NOTICE_TRAIL_CAP = 8

interface ToastOptions {
  readonly title: string
  readonly message: string
  readonly variant?: "info" | "success" | "warning" | "error"
  readonly sessionID?: string
  readonly duration?: number
}

export interface NoticesDeps {
  /** The a `/goal` (or palette) response opens the detail view for the notice's session. */
  readonly showStatusDialog: (sessionID: string, fallback: string) => void
  readonly currentSession: () => string | undefined
  readonly safeToast: (options: ToastOptions) => void
  /** The host's best-effort OS notification for an attention-worthy notice. */
  readonly notify: (input: { title: string; message: string; notification: { when: "blurred" }; sound: { name: "done" | "error"; when: "blurred" } }) => Promise<unknown>
  /** A session's title for the trail and foreign block; the id tail is the fallback. */
  readonly sessionTitle: (sessionID: string) => string | undefined
}

export const createNotices = (deps: NoticesDeps) => {
  const [noticeTrail, setNoticeTrail] = createSignal<Readonly<Record<string, readonly Notice[]>>>({})
  const noteNotice = (notice: Notice): void => {
    setNoticeTrail((previous) => {
      const tail = [...(previous[notice.sessionID] ?? []), notice].slice(-NOTICE_TRAIL_CAP)
      return { ...previous, [notice.sessionID]: tail }
    })
  }
  const sessionLabel = (sessionID: string): string => {
    try {
      return deps.sessionTitle(sessionID) ?? sessionID
    } catch {
      return sessionID.slice(-12)
    }
  }
  const onNotice = (notice: Notice) => {
    try {
      onNoticeInner(notice)
    } catch (error) {
      logUiError("notice handler failed", error)
      deps.safeToast({ title: "goal plugin notice handler failed", message: "see logs", variant: "error", duration: TOAST_WARNING_MS })
    }
  }
  const onNoticeInner = (notice: Notice) => {
    noteNotice(notice)
    const here = deps.currentSession() === notice.sessionID
    if (notice.kind === "status") {
      // formatStatus() repeats the title in its first line ("Goal active: ..."); the dialog renders from the live snapshot itself.
      // Always open the detail view for the session the notice carries: the notice is the response to an explicit
      // /goal (or palette) action, so the sessionID identifies where to point it; the previous current-tab gate could
      // swallow the response entirely when the TUI route did not match.
      deps.showStatusDialog(notice.sessionID, notice.message)
      return
    }
    const important = ATTENTION_KINDS.has(notice.kind)
    if (!here && !important) return
    // Passing sessionID lets the host offer an "Open" action when the notice belongs to a session family
    // that is not currently open (see the plugin toast adapter in the host sources, plugin/api.tsx).
    deps.safeToast({
      title: `${goalGlyph(motionDisabled(process.env))} ${notice.title}`,
      message: notice.message,
      variant: notice.level,
      sessionID: notice.sessionID,
      duration: notice.level === "error" || notice.level === "warning" ? TOAST_WARNING_MS : TOAST_NOTICE_MS,
    })
    if (important)
      try {
        // Best-effort like the toast: a host-side notify failure (renderer gone, OS notification
        // refused, attention subsystem detached) must never surface as an unhandled rejection —
        // and must not vanish either: this notify is the only signal that reaches a blurred,
        // away user for an achieved/failed goal, so a silent failure reads as "no sound ever
        // came" with no trace in the host log. Log it (fenced inside logUiError) and move on;
        // the toast already landed.
        void deps.notify({
          title: `OpenCode \u00B7 ${notice.title}`,
          message: notice.message,
          notification: { when: "blurred" },
          sound: { name: notice.kind === "achieved" ? "done" : "error", when: "blurred" },
        }).catch((error) => logUiError("notice attention notify failed", error))
      } catch (error) {
        logUiError("notice attention notify failed", error)
      }
  }
  return { trail: noticeTrail, sessionLabel, onNotice }
}
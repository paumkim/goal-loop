/**
 * Non-JSX helpers for the TUI plugin in `app.tsx`: setup-scope timer/disposer bookkeeping, the shared
 * error logger, the ordered re-pull, and the display-elapsed helper. Pure of the plugin's reactive state
 * and of JSX, so they live beside `app.tsx` rather than inside it.
 */
import { errorSignature } from "../core/errors/index.ts"
import { isLive, isPlanningSnapshot, type GoalSnapshot } from "../core/foundation/types.ts"
import { dropSessions, type GoalSnapshotCacheEntry } from "../core/telemetry/entries.ts"
import { BREATH_PHASE_MS, contextMenuRows, expiredTerminalSessionIDs, nextMenuIndex, staleUnprovenSessionIDs, staleRecentlyTerminalSessionIDs } from "../core/ui/hud.ts"
import { TOAST_COPY_MS, TOAST_DIALOG_ERROR_MS, TOAST_ERROR_MS } from "./constants.ts"
import { userFacingError } from "./error.ts"
import { pruneActivityMapToKnownSessions, type ActivityMap } from "./intent.ts"
import { createSignal, onCleanup } from "solid-js"

/**
 * The dialog find-open signal's single production owner. The dialog reports its local find-bar state
 * upward through `setFindOpen` (its `onFindOpenChange`), and the keymap layer reads `findOpen` so
 * single-letter/digit chords yield to typing while the query owns the keyboard. The app resets the
 * signal through `resetFindOpen` at every exit from the dialog — the programmatic close, the host
 * dialog's own `onClose`, and plugin teardown — so chords re-arm at once and a reopened dialog never
 * inherits a stale find-open from a previous one.
 */
export const createFindOpenState = () => {
  const [findOpen, setFindOpen] = createSignal(false)
  const resetFindOpen = (): void => { setFindOpen(false) }
  return { findOpen, setFindOpen, resetFindOpen }
}

/**
 * Setup-scope timer and disposer bookkeeping: one owner for the per-session intent fades, the terminal
 * acknowledgments, the in-dialog copy ack, the clock tick and the tool-event subscriptions. The
 * callbacks stay at their call sites — only the scheduling, tracking and teardown move here.
 */
export const createTimerBookkeeping = () => {
  const intentTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const terminalTimers = new Set<ReturnType<typeof setTimeout>>()
  const toolEventDisposers: Array<() => void> = []
  let statusCopiedTimer: ReturnType<typeof setTimeout> | undefined
  let clockTimer: ReturnType<typeof setInterval> | undefined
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
    /** Self-terminating terminal acknowledgment: it removes itself from the tracked set when it fires. */
    noteTerminal: (ms: number, onExpire: () => void): void => {
      const timer = setTimeout(() => {
        terminalTimers.delete(timer)
        onExpire()
      }, ms)
      terminalTimers.add(timer)
    },
    /** One replaceable in-dialog copy acknowledgment. */
    noteStatusCopy: (ms: number, onExpire: () => void): void => {
      if (statusCopiedTimer) clearTimeout(statusCopiedTimer)
      statusCopiedTimer = setTimeout(onExpire, ms)
    },
    trackDisposers: (...disposers: Array<() => void>): void => {
      toolEventDisposers.push(...disposers)
    },
    startClock: (tick: () => void, ms: number): void => {
      if (clockTimer) clearInterval(clockTimer)
      clockTimer = setInterval(tick, ms)
    },
    dispose: (): void => {
      if (clockTimer) clearInterval(clockTimer)
      for (const dispose of toolEventDisposers) dispose()
      for (const pending of intentTimers.values()) clearTimeout(pending)
      intentTimers.clear()
      if (statusCopiedTimer) clearTimeout(statusCopiedTimer)
      for (const pending of terminalTimers) clearTimeout(pending)
      terminalTimers.clear()
    },
  }
}

/**
 * Keep the full error — stack included — in the host log, while only `userFacingError()` text reaches
 * the user. Previously the dialog toast and the render fallback PAINTED the raw stack; that leaked raw
 * frames (and host paths) into the panel. Logging here preserves the diagnostic that was shown, and the
 * try/catch keeps a broken console from taking the UI down.
 */
export const logUiError = (where: string, error: unknown): void => {
  try {
    console.error(`goal-loop: ${where}`, error)
  } catch {
    // Logging must never take the UI down.
  }
}

/**
 * One ordered re-pull: the RPC answer first, the mirror only when that answer failed. The mirror is a
 * best-effort copy of an earlier emission; reading it alongside (or after) a slow RPC let a stale
 * snapshot win the last-write race and roll the chrome back on reconnect and every stale tick. This is
 * the same posture `ensure` already takes, lifted to the two fire-and-forget paths. Both steps are
 * guarded, so the helper never rejects: callers can fire it without a `.catch`.
 */
export const refreshThenStorage = async (refresh: () => Promise<boolean>, refreshFromStorage: () => Promise<boolean>): Promise<boolean> => {
  try {
    if (await refresh()) return true
  } catch (error) {
    // A failed pull is exactly the case the mirror backstops — but trace the rejection:
    // both callers discard the outcome, so a wedged RPC bridge would otherwise retry
    // silently every stale tick. A resolved false (malformed payload) stays unlogged.
    logUiError("refresh-then-storage pull failed", error)
  }
  try {
    return await refreshFromStorage()
  } catch {
    return false
  }
}

/**
 * Whether a missing mirror file converges a cached entry to cleared. The server unlinks the
 * mirror on a null emission, so with the RPC also dead an absent file is the only remaining
 * clear signal: without it the cached live pill retries the same two failures forever. Only a
 * genuinely absent file counts — present-but-unusable (malformed, foreign) keeps the cache —
 * and only for a live entry that is not the arm-time planning placeholder, which has no
 * persisted record (hence no mirror) until the real arm lands.
 */
export const mirrorMissingConvergesLive = (cached: GoalSnapshot | null | undefined, mirrorFilePresent: boolean): boolean =>
  cached != null && isLive(cached.status) && !mirrorFilePresent && !isPlanningSnapshot(cached, cached.sessionID)

/**
 * The storage fallback for a re-pull: read the mirror the server writes on every `changed`
 * emission instead of the wedged RPC bridge. Used only where a re-pull is due (15s stale-chrome
 * tick, pump reconnect, first view whose pull failed); a genuinely absent mirror (unlinked on
 * clear) converges a cached live entry to null (see `mirrorMissingConvergesLive`) through the
 * normal pull intake, so live→cleared releases the HUD arm and pin like any clear — a wrong
 * convergence self-heals on the next pull. Resolves false when there is nothing to converge.
 */
export const createStorageRefresher = (deps: {
  readonly readMirror: (sessionID: string) => GoalSnapshot | undefined
  readonly mirrorPresent: ((sessionID: string) => boolean) | undefined
  readonly cachedGoal: (sessionID: string) => GoalSnapshot | null | undefined
  readonly put: (sessionID: string, goal: GoalSnapshot | null, fromPull: boolean) => void
  readonly logError?: (where: string, error: unknown) => void
}): ((sessionID: string) => Promise<boolean>) => async (sessionID: string): Promise<boolean> => {
  const logError = deps.logError ?? logUiError
  try {
    const goal = deps.readMirror(sessionID)
    if (goal !== undefined) { deps.put(sessionID, goal, true); return true }
    const mirrorPresent = deps.mirrorPresent
    if (mirrorPresent && mirrorMissingConvergesLive(deps.cachedGoal(sessionID), mirrorPresent(sessionID))) { deps.put(sessionID, null, true); return true }
    return false
  } catch (error) {
    // Mirror read faults warn once inside the mirror and never throw here; what lands in
    // this catch is a faulting intake (put/entries). Both callers discard the boolean, so
    // without this line the stale tick would retry the same fault with no trace.
    logError("storage refresh failed", error)
    return false
  }
}

/**
 * The ordered re-pull with its one-at-a-time guard: `pull` is `refreshThenStorage` over the
 * caller's RPC pull and storage fallback, and `pullGuarded` refuses to stack a second pull on
 * a hung first one for the same session.
 */
export const createSessionPuller = (deps: {
  readonly refresh: (sessionID: string) => Promise<boolean>
  readonly refreshFromStorage: (sessionID: string) => Promise<boolean>
}): {
  readonly pull: (sessionID: string) => Promise<boolean>
  readonly pullGuarded: (sessionID: string) => void
} => {
  const pull = (sessionID: string): Promise<boolean> =>
    refreshThenStorage(() => deps.refresh(sessionID), () => deps.refreshFromStorage(sessionID))
  // One re-pull per session at a time. The 15s stale-chrome tick must not stack a second pull on a
  // hung first one: a late answer from the older pull can last-write-win through put() and roll a
  // live pill back to stale chrome, hiding the current agent activity. The guard is local to this
  // mount and cleared in finally so a rejected pull never black-holes a session forever.
  const repulling = new Set<string>()
  const pullGuarded = (sessionID: string): void => {
    if (repulling.has(sessionID)) return
    repulling.add(sessionID)
    void pull(sessionID).finally(() => repulling.delete(sessionID))
  }
  return { pull, pullGuarded }
}

/**
 * A dialog-open refresh's landing: flag the dialog's notice stale when the fresh pull failed —
 * but only while the refreshed session still owns the dialog. The refresh is async, so without
 * this guard an answer landing after a session switch would paint or clear the staleness banner
 * on the newly opened dialog.
 */
export const createDialogNoticeRefresher = (deps: {
  readonly refresh: (sessionID: string) => Promise<boolean>
  readonly currentDialogSession: () => string | undefined
  readonly setNoticeStale: (stale: boolean) => void
  readonly logError?: (where: string, error: unknown) => void
}): ((sessionID: string) => void) => (sessionID: string): void => {
  const logError = deps.logError ?? logUiError
  void deps.refresh(sessionID).then((fresh) => { if (deps.currentDialogSession() === sessionID) deps.setNoticeStale(!fresh) }).catch((error) => {
    // The rejection itself must leave a trace (production refresh rejects on RPC failure); a
    // resolved false is only "not fresh", which the stale banner already shows.
    logError("dialog notice refresh failed", error)
    if (deps.currentDialogSession() === sessionID) deps.setNoticeStale(true)
  })
}

/** Re-pull every stale-unproven session, then every stale recently-terminal one (the tick's two loops, unproven first). */
export const repullStaleSessions = (
  entries: Readonly<Record<string, GoalSnapshotCacheEntry>>,
  nowMs: number,
  repull: (sessionID: string) => void,
): void => {
  for (const sid of staleUnprovenSessionIDs(entries, nowMs)) repull(sid)
  for (const sid of staleRecentlyTerminalSessionIDs(entries, nowMs)) repull(sid)
}

/** Re-pull every unproven session regardless of age (`minAgeMs` 0) — the reconnect catch-up loop. */
export const pullUnprovenSessions = (
  entries: Readonly<Record<string, GoalSnapshotCacheEntry>>,
  nowMs: number,
  pull: (sessionID: string) => Promise<boolean>,
): void => {
  for (const sid of staleUnprovenSessionIDs(entries, nowMs, 0)) void pull(sid)
}

/** Elapsed wall time for display: the record's elapsed plus the idle time since the snapshot arrived (live goals only). */
export const elapsedOf = (g: GoalSnapshot, receivedAt: number | undefined, nowMs: number) =>
  g.status === "active" ? g.elapsedMs + Math.max(0, nowMs - (receivedAt ?? nowMs)) : g.elapsedMs

type EntriesSetter = (
  update: (previous: Readonly<Record<string, GoalSnapshotCacheEntry>>) => Readonly<Record<string, GoalSnapshotCacheEntry>>,
) => void
type ActivitySetter = (update: (previous: ActivityMap) => ActivityMap) => void

/**
 * The clock tick's end-of-life pass, kept out of `app.tsx` (tracked size debt that may not grow):
 * expire terminal entries whose re-pull window has lapsed, then sweep activity entries whose
 * session is absent from the expired cache. The sweep matters because an in-flight-only activity
 * entry has no fade timer — a dropped host terminal event would strand it and its pill icon for
 * the life of the TUI — while a session with no cache entry can never paint an icon anyway. The
 * entries map is read once, synchronously, by the tick, so computing the expired set from that
 * read is the same pruning the previous functional update performed.
 */
export const expireEntriesAndSweepActivity = (deps: {
  readonly entries: Readonly<Record<string, GoalSnapshotCacheEntry>>
  readonly nowMs: number
  readonly keepSessionID: string | undefined
  readonly setEntries: EntriesSetter
  readonly setActivity: ActivitySetter
}): void => {
  const nextEntries = dropSessions(
    deps.entries,
    expiredTerminalSessionIDs(deps.entries, deps.nowMs, deps.keepSessionID),
    deps.keepSessionID,
  )
  deps.setEntries(() => nextEntries)
  deps.setActivity((previous) => pruneActivityMapToKnownSessions(previous, nextEntries))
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

/** The clipboard target names the copy affordances use, from the one-line condition to a quoted dossier section. */
export type CopyWhat = "condition" | "reason" | "summary" | "verify" | "dossier" | "section"

/**
 * OSC52 copy with its three outcomes kept distinct: copied (the label's success toast), refused
 * by the terminal (`false` — a warning, not an error: nothing threw), and thrown (a failed-action
 * error toast through `toastError`). The label table lives with the copier because the toast copy
 * is the copier's contract, not the caller's.
 */
export const createClipboardCopier = (deps: {
  readonly copyOSC52: (text: string) => boolean
  readonly safeToast: (options: ToastOptions) => void
  readonly toastError: (title: string, error: unknown, sessionID?: string, detail?: string) => void
}): ((text: string, sessionID: string | undefined, what?: CopyWhat) => boolean) => {
  const copyLabel: Readonly<Record<CopyWhat, { title: string; message: string }>> = {
    condition: { title: "condition copied", message: "goal condition is on the clipboard" },
    reason: { title: "reason copied", message: "the evaluator's reason is on the clipboard" },
    summary: { title: "summary copied", message: "the summary is on the clipboard" },
    verify: { title: "verify tail copied", message: "the verifier output tail is on the clipboard" },
    dossier: { title: "dossier copied", message: "the goal dossier markdown is on the clipboard" },
    section: { title: "section copied", message: "the quoted dossier section is on the clipboard" },
  }
  return (text: string, sessionID: string | undefined, what: CopyWhat = "condition"): boolean => {
    try {
      const ok = deps.copyOSC52(text)
      const label = copyLabel[what]
      deps.safeToast({
        title: ok ? label.title : "copy unavailable",
        message: ok ? label.message : "the terminal refused OSC52 clipboard access",
        variant: ok ? "success" : "warning",
        duration: TOAST_COPY_MS,
        sessionID,
      })
      return ok
    } catch (error) {
      deps.toastError("copy failed", error, sessionID)
      return false
    }
  }
}

/**
 * The one road to clearing an armed goal: every clear affordance (the dialog, the card footer,
 * the menu danger row, the palette command) funnels through the host's native confirm dialog,
 * which fails closed — when the dialog is unavailable or dismissed, nothing is cleared. The
 * message names what is actually lost so the decision is informed, not reflexive. A confirmed
 * wipe must never fail silently either: a rejected (or synchronously thrown) clear reports with
 * the same grammar as a failed copy, so the user learns the goal is still armed.
 */
export const createClearGoalRequester = (deps: {
  readonly confirm: (options: { title: string; message: string; label: { confirm: string; cancel: string } }) => Promise<boolean | undefined>
  readonly clear: (sessionID: string) => Promise<unknown>
  readonly toastError: (title: string, error: unknown, sessionID?: string, detail?: string) => void
}): ((sessionID: string | undefined) => void) => (sessionID: string | undefined): void => {
  if (!sessionID) return
  try {
    const message = "Clear the armed goal and its history? This cannot be undone."
    void deps.confirm({ title: "Clear goal", message, label: { confirm: "clear goal", cancel: "keep" } })
      .then((ok) => {
        if (ok !== true) return
        const clearFailed = (error: unknown) =>
          deps.toastError("clear failed", error, sessionID)
        try {
          void deps.clear(sessionID).catch(clearFailed)
        } catch (error) {
          clearFailed(error)
        }
      })
      .catch((error) => logUiError("clear confirmation failed", error))
  } catch (error) {
    // Fail closed: no confirmation, no clear — but the fault still logs.
    logUiError("clear confirmation failed", error)
  }
}

/**
 * The dashboard opener reads the cached goal for its fallback line before delegating; a dead
 * entries signal there must not swallow the click without a log line (the dialog itself logs
 * and toasts its own faults once open).
 */
export const createDashboardOpener = (deps: {
  readonly entries: () => Readonly<Record<string, GoalSnapshotCacheEntry>>
  readonly showStatusDialog: (sessionID: string, fallback: string) => void
}): ((sessionID: string | undefined) => void) => (sessionID: string | undefined): void => {
  if (!sessionID) return
  try {
    const g = deps.entries()[sessionID]?.goal
    // showStatusDialog disarms the card at the choke point; nothing to reset here.
    deps.showStatusDialog(sessionID, g?.condition ?? "goal")
  } catch (error) { logUiError("open dashboard failed", error) }
}

/**
 * Closes the detail dialog the same way the Esc key does: `clearDialog` tears down the active
 * dialog (host modal mode off, backdrop gone, the dialog's onClose runs — which also resets the
 * plugin's dialog-open flag and scroll ref). The flag resets here too so the keymap layer disarms
 * even if the host never fires onClose for a programmatically cleared dialog — and the resets run
 * even when the teardown itself throws, so a dead host dialog cannot strand the layer armed.
 */
export const createStatusDialogCloser = (deps: {
  readonly clearDialog: () => void
  readonly setOpen: (open: boolean) => void
  readonly setSession: (sessionID: string | undefined) => void
  readonly resetFindOpen: () => void
  readonly clearScrollRef: (value: undefined) => void
}): (() => void) => (): void => {
  try {
    deps.clearDialog()
  } catch (error) { logUiError("close status dialog failed", error) }
  deps.setOpen(false)
  deps.setSession(undefined)
  deps.resetFindOpen()
  deps.clearScrollRef(undefined)
}

/**
 * Host-chrome navigation faults can only fail silently: there is no in-modal ack for a navigation
 * that never happened, so each opener logs its fault instead of reading as a dead control. The
 * two transcript doors (the dialog affordance and the digit chord) share the router thunk but
 * keep their distinct titles.
 */
export const createHostOpeners = (deps: {
  readonly navigateToSession: (sessionID: string) => void
  readonly openTab: (sessionID: string) => void
}): {
  readonly openViewTranscript: (sessionID: string) => void
  readonly openTranscript: (sessionID: string) => void
  readonly openTab: (sessionID: string) => void
} => ({
  openViewTranscript: (sessionID: string): void => {
    try { deps.navigateToSession(sessionID) } catch (error) { logUiError("view transcript failed", error) }
  },
  openTranscript: (sessionID: string): void => {
    try { deps.navigateToSession(sessionID) } catch (error) { logUiError("open transcript failed", error) }
  },
  openTab: (sessionID: string): void => {
    try { deps.openTab(sessionID) } catch (error) { logUiError("open tab failed", error) }
  },
})

/** The HUD accessors the completion release drives; structural so the factory never names the mount's return type. */
export interface HudLike {
  readonly getHudSession: () => string | undefined
  readonly setHudSession: (sessionID: string | undefined) => void
  readonly setContextOpen: (open: boolean) => void
  readonly setContextIndex: (index: number) => void
  readonly dropPin: (sessionID: string | undefined) => void
}

/**
 * The completion moment's chrome release: when a goal goes live→terminal, disarm the card session
 * (only if this session still owns it), collapse the menu, and drop its pin — a finished goal must
 * not leave armed chrome behind. The `hud` dep is a lazy thunk because the completion intake is
 * wired before the HUD view exists; the factory must not call it at creation. A fault still logs:
 * the swallow stays (dead signal cleanup), but it is never silent.
 */
export const createCompletionReleaser = (deps: {
  readonly hud: () => HudLike
}): ((sessionID: string) => void) => (sessionID: string): void => {
  try {
    if (deps.hud().getHudSession() === sessionID) deps.hud().setHudSession(undefined)
    deps.hud().setContextOpen(false)
    deps.hud().setContextIndex(0)
    deps.hud().dropPin(sessionID)
  } catch (error) { logUiError("hud completion release failed", error) }
}

/**
 * The dossier palette commands all resolve the same live/queued goal and swallow every failure;
 * only the terminal action differs. Keep that lookup-and-ignore posture in one place.
 */
export const createDossierActionRunner = (deps: {
  readonly currentSession: () => string | undefined
  readonly live: (sessionID: string | undefined) => GoalSnapshot | undefined
  readonly entries: () => Readonly<Record<string, GoalSnapshotCacheEntry>>
}): ((action: (sessionID: string | undefined, goal: GoalSnapshot | null | undefined) => unknown) => void) =>
  (action: (sessionID: string | undefined, goal: GoalSnapshot | null | undefined) => unknown): void => {
    try {
      const sessionID = deps.currentSession()
      const goal = deps.live(sessionID) ?? deps.entries()[sessionID ?? ""]?.goal
      action(sessionID, goal)
    } catch (error) { logUiError("dossier action failed", error) }
  }

/**
 * Opens the status dialog behind a guard: the full error goes to the host log, the user gets a
 * plain-language error toast, and even that toast failing must not take the plugin down. The
 * `showInner` dep is a thunk because the inner dialog is defined after the guarded opener in
 * the composition root; it is called only once setup has finished.
 */
export const createStatusDialogShower = (deps: {
  readonly showInner: (sessionID: string, fallback: string) => void
  readonly showToast: (options: ToastOptions) => void
}): ((sessionID: string, fallback: string) => void) => (sessionID: string, fallback: string): void => {
  try {
    deps.showInner(sessionID, fallback)
  } catch (error) {
    logUiError("status dialog failed", error)
    try {
      deps.showToast({ title: "goal-loop error (dialog)", message: userFacingError(error), variant: "error", duration: TOAST_DIALOG_ERROR_MS })
    } catch {
      // Even the error toast must not take the plugin down.
    }
  }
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

/**
 * The three HUD keymap runs, each behind the same guard: Esc dismiss collapses the context menu
 * first and disarms the card second; ↑/↓ step the menu selection over the same rows the mouse
 * paints. A dead signal there must log instead of swallowing the key event silently.
 */
export const createHudKeyHandlers = (deps: {
  readonly contextOpen: () => boolean
  readonly setContextOpen: (open: boolean) => void
  readonly setContextIndex: (update: number | ((previous: number) => number)) => void
  readonly getHudSession: () => string | undefined
  readonly setHudSession: (sessionID: string | undefined) => void
  readonly contextRowsFor: (sessionID: string | undefined) => readonly { readonly enabled: boolean }[]
}): {
  readonly dismiss: () => void
  readonly menuUp: () => void
  readonly menuDown: () => void
} => ({
  dismiss: (): void => {
    try {
      if (deps.contextOpen()) { deps.setContextOpen(false); deps.setContextIndex(0) } else { deps.setHudSession(undefined) }
    } catch (error) { logUiError("hud key handler failed", error) }
  },
  menuUp: (): void => {
    try { deps.setContextIndex((v) => nextMenuIndex(v, -1, deps.contextRowsFor(deps.getHudSession()))) } catch (error) { logUiError("hud key handler failed", error) }
  },
  menuDown: (): void => {
    try { deps.setContextIndex((v) => nextMenuIndex(v, 1, deps.contextRowsFor(deps.getHudSession()))) } catch (error) { logUiError("hud key handler failed", error) }
  },
})

/**
 * The context-menu rows for one goal: the reason row needs the evaluator's reason on the record,
 * the dossier rows need a record at all. The mount wires copy and dossier unconditionally, so the
 * rows derive from the goal data alone — there is no wiring half to recheck here.
 */
export const contextRowsForGoal = (goal: GoalSnapshot | null | undefined): ReturnType<typeof contextMenuRows> =>
  contextMenuRows({
    hasReason: Boolean(goal?.reason),
    hasDossier: Boolean(goal),
  })
/**
 * The pill breath's timer effect body: while the goal is alive (`animated`, motion allowed) the
 * phase advances on the breath tick and the interval dies with the effect; otherwise the phase
 * rests at 0. The pill is always painted while showing, so the gate is exactly animated+motion —
 * no card gate belongs here: open or closed, an alive goal breathes.
 */
export const createBreathTimer = (deps: {
  readonly animated: () => boolean
  readonly motionOk: boolean
  readonly setPhase: (update: number | ((phase: number) => number)) => void
  readonly startTimer?: (tick: () => void, ms: number) => ReturnType<typeof setInterval>
  readonly stopTimer?: (timer: ReturnType<typeof setInterval>) => void
  readonly registerCleanup?: (cleanup: () => void) => void
}): (() => void) => () => {
  if (deps.animated() && deps.motionOk) {
    const startTimer = deps.startTimer ?? ((tick, ms) => setInterval(tick, ms))
    const stopTimer = deps.stopTimer ?? ((timer) => clearInterval(timer))
    const timer = startTimer(() => deps.setPhase((phase) => (phase + 1) % 4), BREATH_PHASE_MS)
    ;(deps.registerCleanup ?? onCleanup)(() => stopTimer(timer))
    return
  }
  deps.setPhase(0)
}
/**
 * The measured mount width's disarm reset: when the card is not armed, drop the measured width
 * so re-arming waits for a fresh probe instead of painting one pass at the stale width.
 */
export const createMountWidthReset = (deps: {
  readonly cardArmed: () => unknown
  readonly reset: (value: undefined) => void
}): (() => void) => () => {
  if (!deps.cardArmed()) deps.reset(undefined)
}

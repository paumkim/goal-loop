/**
 * Non-JSX helpers for the TUI plugin in `app.tsx`: setup-scope timer/disposer bookkeeping, the shared
 * error logger, the ordered re-pull, and the display-elapsed helper. Pure of the plugin's reactive state
 * and of JSX, so they live beside `app.tsx` rather than inside it.
 */
import { isLive, isPlanningSnapshot, type GoalSnapshot } from "../core/foundation/types.ts"
import { dropSessions, type GoalSnapshotCacheEntry } from "../core/telemetry/entries.ts"
import { expiredTerminalSessionIDs, staleUnprovenSessionIDs, staleRecentlyTerminalSessionIDs } from "../core/ui/hud.ts"
import { pruneActivityMapToKnownSessions, type ActivityMap } from "./intent.ts"
import { createSignal } from "solid-js"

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
}): ((sessionID: string) => void) => (sessionID: string): void => {
  void deps.refresh(sessionID).then((fresh) => { if (deps.currentDialogSession() === sessionID) deps.setNoticeStale(!fresh) }).catch(() => { if (deps.currentDialogSession() === sessionID) deps.setNoticeStale(true) })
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

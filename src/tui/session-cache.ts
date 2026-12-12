/**
 * The TUI's snapshot cache: the entries signal intake (`put`), the lazy first-view fetch (`ensure`) and
 * the ordered re-pull (`refresh`). Extracted from `app.tsx` so the composition root wires the server
 * bridge and the view modules instead of owning the intake rules.
 *
 * The intake is where one dropped `changed` event becomes stalled chrome, so its invariants live here in
 * one place: the arm-time planning placeholder is preserved against stale re-pulls, a live→terminal
 * transition arms the completion acknowledgment exactly once, and identical snapshots never re-arm it.
 */
import type { Setter } from "solid-js"
import { errorSignature } from "../core/errors/index.ts"
import { isLive, isPlanningSnapshot, type GoalSnapshot } from "../core/foundation/types.ts"
import { preserveCarriedFields, applySnapshot, goalsEqual, shouldKeepPlanningPlaceholder, isStalePlanningPull, type GoalSnapshotCacheEntry } from "../core/telemetry/entries.ts"
import { makeGoalRefresh } from "../core/ui/repull.ts"
import { logUiError } from "./app-helpers.ts"

export interface SessionCacheDeps {
  /** Fetch a session's current snapshot from the server (routed by the caller's `at()` lookup). May reject. */
  readonly fetch: (sessionID: string) => Promise<unknown>
  readonly entries: () => Readonly<Record<string, GoalSnapshotCacheEntry>>
  readonly setEntries: Setter<Readonly<Record<string, GoalSnapshotCacheEntry>>>
  /** The session an open dialog renders; its entry is never evicted by the stale tick. */
  readonly statusDialogSession: () => string | undefined
  /** Release the HUD arm, context menu and pin on a live→terminal (or cleared) intake. */
  readonly releaseCompletion: (sessionID: string) => void
  /** Arm the completion acknowledgment for a terminal snapshot. */
  readonly noteTerminal: (sessionID: string, goal: GoalSnapshot) => void
  /** Disarm any stale acknowledgment when a fresh live goal lands. */
  readonly dropTerminal: (sessionID: string) => void
  /** Convergence fallback read when the RPC pull fails or returns a malformed payload. */
  readonly refreshFromStorage: (sessionID: string) => Promise<boolean>
}

/**
 * Builds the cache's three entry points. `refresh` never throws synchronously — every failure mode folds
 * into the promise (see `makeGoalRefresh`), so a caller's `.catch` is the real boundary.
 */
export const createSessionCache = (deps: SessionCacheDeps) => {
  const { entries, setEntries, statusDialogSession, releaseCompletion, noteTerminal, dropTerminal, refreshFromStorage } = deps
  // Bound the one-shot marker set: unlike the entries cache it has no cap, so a long-lived TUI over
  // months of session churn would grow it without limit. Clearing wholesale is safe — a re-ensured
  // session just re-pulls once through the same path.
  const requested = new Set<string>()
  const REQUESTED_CAP = 256
  // Last first-view pull rejection logged per session: a wedged RPC fails every render retry, and
  // the marker is released on failure so the next render retries — logging each retry would flood
  // the host log at render cadence. One line per distinct error; a successful pull clears it.
  const pullFailureBySession = new Map<string, string>()
  // When a planning placeholder was last seen per session. A re-pull's answer can be composed while
  // the planner still had no record and delivered after the arm event; this grace window keeps that
  // stale answer from being read as the freshly armed goal's completion. TUI-local, like the pin.
  const planningSeenAt = new Map<string, number>()

  const put = (sessionID: string, goal: GoalSnapshot | null, fromPull = false) => {
    // Completion-moment detection runs before the entries update: a live→terminal transition
    // arms the acknowledgment pill, a fresh live goal disarms any stale one. Best-effort.
    let planningInFlight = false
    try {
      const previous = entries()[sessionID]?.goal
      if (isPlanningSnapshot(goal, sessionID)) {
        planningSeenAt.set(sessionID, Date.now())
        if (planningSeenAt.size > 64) planningSeenAt.clear()
      }
      // The arm-time planner's bar is a live placeholder with no server record. A re-pull while the
      // planner runs (or a late one after the arm event) resolves null or a stale terminal record;
      // reading that as the placeholder's completion is what flashed a stale completion, closed the
      // HUD and dropped the indicator. Keep the placeholder until the real arm snapshot lands.
      planningInFlight = shouldKeepPlanningPlaceholder(previous, goal, sessionID, fromPull)
      // Same stale answer, delivered after arm: the cache now holds the real record, so identify it
      // by the planning window instead. Only pull-sourced answers are suppressed — a `changed`
      // event (including a user's `cleared`) is always authoritative.
      if (!planningInFlight && fromPull && isStalePlanningPull(planningSeenAt.get(sessionID), goal, Date.now())) planningInFlight = true
      // An identical snapshot changes nothing — skip re-arming so the ack window stays 45s from the transition.
      const unchanged = previous && goal ? goalsEqual(previous, goal) : false
      const wasLive = previous != null && isLive(previous.status)
      const nowTerminal = goal !== null && goal !== undefined && !isLive(goal.status)
      const gone = goal === null || goal === undefined || nowTerminal
      if (!planningInFlight && !unchanged && wasLive && gone) {
        // Every live→terminal (or cleared) intake releases the HUD arm, the context menu and the pin —
        // whether or not an acknowledgment pill arms. Nothing from the finished goal sticks around to
        // swallow Esc, re-open the card or re-pin its condition onto the next arm in this session.
        releaseCompletion(sessionID)
        if (goal && goal.status !== "cleared") noteTerminal(sessionID, goal)
      } else if (goal && isLive(goal.status)) {
        dropTerminal(sessionID)
      }
    } catch (error) {
      logUiError("snapshot ack probe failed", error)
      // The acknowledgment is chrome; a failed probe must not break snapshot intake.
    }
    // Keep the live bar painted: a null/stale re-pull must not replace the placeholder in the cache
    // or the pill unmounts. The real arm snapshot has a different id and flows through normally.
    if (planningInFlight) return
    // The `get` RPC pull carries the context estimate and spend; `changed` events usually do not — carry both forward.
    const mergedGoal = preserveCarriedFields(entries()[sessionID]?.goal, goal)
    const mergedNow = Date.now()
    return setEntries((previous) => applySnapshot(previous, sessionID, mergedGoal, mergedNow, statusDialogSession()))
  }

  /** Lazily fetches a session's goal the first time a view asks for it; events keep it fresh afterwards. */
  const ensure = (sessionID: string) => {
    if (requested.has(sessionID)) return
    if (requested.size >= REQUESTED_CAP) requested.clear()
    requested.add(sessionID)
    // makeGoalRefresh resolves false on a malformed payload and rejects on an RPC failure —
    // release the marker on either so the next render retries instead of black-holing this
    // session's pill forever, and take the storage backstop in both cases: RPC lost, but the
    // persisted record may still answer (storage is not proxied through the RPC bridge). The
    // rejection used to land only in the catch below, so the wedged-bridge case — the one this
    // fallback exists for — never consulted storage on first view and left no trace.
    const fallbackToStorage = () => {
      requested.delete(sessionID)
      void refreshFromStorage(sessionID).catch((error) => logUiError("ensure storage refresh failed", error))
    }
    refresh(sessionID)
      .then((ok) => {
        if (ok) pullFailureBySession.delete(sessionID)
        else fallbackToStorage()
      })
      .catch((error) => {
        const signature = errorSignature(error)
        if (pullFailureBySession.get(sessionID) !== signature) {
          if (pullFailureBySession.size >= REQUESTED_CAP) pullFailureBySession.clear()
          pullFailureBySession.set(sessionID, signature)
          logUiError("ensure pull failed", error)
        }
        fallbackToStorage()
      })
  }

  const refresh = makeGoalRefresh({
    get: (sessionID) => deps.fetch(sessionID),
    put: (sessionID, goal) => put(sessionID, goal, true),
  })

  return { refresh, put, ensure }
}
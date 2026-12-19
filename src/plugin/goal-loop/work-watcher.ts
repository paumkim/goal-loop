/**
 * Work-loop watcher: the plugin-side idle gate for an armed `work` loop.
 *
 * The earlier host automation was removed because it fired every minute regardless of
 * activity and its idle gate depended on the agent knowing how long it had been idle —
 * knowledge it does not have. This watcher knows: `isIdle` is composed in setup.ts from the
 * background tracker's executing flag, the host's own busy/idle stamps, and the live background
 * tracker (running shells and subagents). After a session armed by `work` has been
 * *completely* idle for a full minute — no execution, no tool calls, no subagents — the
 * watcher wakes it exactly once, by whether the turn genuinely finished:
 *   - a completion report was captured since the last wake (a succeeded terminal turn whose own
 *     turn produced text): reset cold plugin-side (`resetContext`: one-shot mark + host compact,
 *     the `/reset-context` contract) and send the post-reset wake text (`workWakeText`); when no
 *     `resetContext` is wired, fall back to the agent-mediated `workStartText` cold reset;
 *   - no report (the turn stalled, failed, was interrupted, or re-captured only an older turn's
 *     text): the same cold reset with `workRetryWakeText`, which tells the next turn to re-derive
 *     the cycle from the recap (which states any pending handoff note) and the tree; only without a wired
 *     `resetContext` does it continue in the carried context (`workRetryText`), because then
 *     there is nothing to reset with. A stalled turn is retried, never silently ended.
 * `stop` disarms. Each wake also advances the persisted empty-belt step index (see
 * `BELT_STEPS` in work-directive.ts): the wake cadence never changes, but when the belt is
 * empty each wake runs the next machine check instead of re-inspecting the same tree.
 *
 * Armed state is persisted to plugin storage (`work/v1/<sessionID>`), mirroring the
 * standby/merge-obligation records. In-memory-only state died at the worst moment: the host
 * reloads the plugin when files under the project change, and a work cycle ends by
 * landing exactly such a change — the reload disposed the instance holding the arm, so
 * the timer never painted and the loop never woke again. The durable record survives
 * reloads, multi-instance loads and host restarts; the in-memory map is a cache the tick
 * rehydrates from storage before probing.
 */
import { isSessionId } from "../../core/coordinator/coordinator-wait.ts"
import { errorSignature } from "../../core/errors/index.ts"
import { isNotFoundError } from "../../core/provider/classify.ts"
import type { FailureInfo, ModelRef, WorkLoopSnapshot } from "../../core/foundation/types.ts"
import { advanceScanCursor, type StoragePort } from "../../runtime/ports.ts"
import { workRecap, workRetryText, workRetryWakeText, workStartText, workWakeText } from "./work-directive.ts"
import { exhaustedWakeDue, isExhaustedWorkReport } from "./work-exhausted.ts"
import { BELT_STEPS, type BeltStep } from "./work-belt.ts"
import { keyFor, parseRecord, RECORD_PREFIX, type WorkWatchRecord } from "./work-record.ts"
import {
  activeMark,
  adoptModel,
  beginWake,
  claimModelSwitchNote,
  classifyWorkModelFailure,
  confirmModel,
  EMPTY_MODEL_HEALTH,
  failureInfoOf,
  modelKey,
  modelSwitchNoteText,
  parkWakes,
  pickReplacementModel,
  recordFailure,
  releaseModelSwitchNote,
  syncSelectedModel,
  settleWake,
  SWITCH_FAIL_COOLDOWN_MS,
  PARK_RECHECK_MS,
  type WorkModelHealth,
  type WorkModelInfo,
} from "./work-model.ts"

/** Continuous complete-idle time an armed session must reach before the watcher wakes it. */
export const WORK_IDLE_MS = 60_000
/** Watcher tick cadence in setup.ts; the wake itself is gated on `WORK_IDLE_MS`, not the tick. */
export const WORK_WATCHER_TICK_MS = 5_000
/**
 * Bound on one idle probe or wake send. The tick holds a re-entrancy guard across those awaits, so a
 * single host call that never resolves would wedge every later tick (and the loop) forever.
 */
export const WORK_PROBE_TIMEOUT_MS = 10_000

/** Host access the model gate needs; absent in tests and probe mode, where wakes stay model-blind. */
export interface WorkModelPort {
  /** The session's current model, or undefined when the host has none selected. */
  current(sessionID: string): Promise<ModelRef | undefined>
  /** Models the host can currently run, in catalog order. */
  list(): Promise<readonly WorkModelInfo[]>
  /** Point the session at another model; the host applies it from the next model call. */
  switchTo(sessionID: string, model: ModelRef): Promise<void>
}

/** Small notice surface for an automatic switch or a park; setup maps it to the TUI notice. */
export interface WorkModelNotice {
  readonly level: "info" | "warning"
  readonly title: string
  readonly message: string
}

export interface WorkLoopWatcherDeps {
  /** False in probe mode: armed sessions never wake unattended from a probe server. */
  readonly enabled: boolean
  readonly now: () => number
  /** True only when the session has no execution, tool work, shell, or subagent in flight. */
  readonly isIdle: (sessionID: string) => Promise<boolean>
  readonly send: (sessionID: string, text: string) => Promise<void>
  /**
   * Plugin-side cold reset before a report (reset) wake: called with the recap before the
   * post-reset wake text is sent, so the agent never has to call `goal_reset_context` itself.
   * Absent keeps the agent-mediated `workStartText` fallback. Never called for retry wakes.
   */
  readonly resetContext?: (sessionID: string, recap: string) => Promise<void>
  /**
   * Durable armed-state store (plugin storage). Absent in tests and probe mode: the watcher then
   * keeps state in memory only, exactly as before persistence existed.
   */
  readonly storage?: StoragePort
  /** Model catalog/session-model access for adaptive wakes. Absent keeps the old model-blind wake. */
  readonly models?: WorkModelPort
  /** Models the wake may auto-switch to (the user's curated set); absent/empty allows the whole catalog. */
  readonly workModels?: readonly ModelRef[]
  /** One notice per automatic model switch or park; a throwing sink must never break the loop. */
  readonly notify?: (sessionID: string, notice: WorkModelNotice) => void
  /**
   * Show one manual-switch note in the session transcript (a synthetic steer that starts no turn).
   * Absent keeps switches note-free (tests and probe mode); the host's own idle-session note stands.
   */
  readonly noteModelSwitch?: (sessionID: string, text: string) => Promise<void>
  /** Belt resolved for the session's project; absent keeps the goal-loop default rotation. */
  readonly belt?: readonly BeltStep[]
  /**
   * Resolve the belt for one session at wake time. Armed state is one store shared by every
   * plugin instance, so an instance running in another project can wake this session; `belt`
   * alone would then name checks this session's project does not have. Absent keeps `belt`.
   */
  readonly beltFor?: (sessionID: string) => Promise<readonly BeltStep[] | undefined>
  /** Handoff-note presence at wake build (true pending, false absent, undefined unknown; absent keeps the lookup instruction). */
  readonly handoffPendingFor?: (sessionID: string) => Promise<boolean | undefined>
  /** Per-probe/send bound; defaults to `WORK_PROBE_TIMEOUT_MS`. Tests pass a small value. */
  readonly probeTimeoutMs?: number
  readonly log?: { warn: (message: string, fields?: Record<string, unknown>) => void }
}

export interface WorkLoopWatcher {
  /** Arm (or re-arm) a session: a fresh cycle is now owed a summary report. */
  arm: (sessionID: string) => void
  /** Disarm: no further wakes for this session until `work` is typed again. */
  stop: (sessionID: string) => void
  /** A summary report was just captured for this armed session (event pump, terminal turns). */
  noteReport: (sessionID: string, text?: string) => void
  /** The session started executing (event pump, execution started): drop the idle clock at once. */
  noteActive: (sessionID: string) => void
  /** A wake turn failed: attribute a model-level error to the model that carried it. */
  noteFailure: (sessionID: string, error: FailureInfo | undefined) => void
  /** The session's model changed (user switch or our rotation): adopt it, and note a manual switch in the transcript at once. */
  noteModelSelected: (sessionID: string, model: ModelRef, previous?: ModelRef) => void
  isArmed: (sessionID: string) => boolean
  /** Live armed state for the TUI idle timer; undefined when the session is not armed. */
  snapshot: (sessionID: string) => WorkLoopSnapshot | undefined
  /** Reload persisted armed state into the in-memory cache. Never rejects. */
  hydrate: () => Promise<void>
  tick: () => Promise<void>
}

interface WorkWatchState {
  /** A summary report has been captured since the last arm/wake. */
  reportSeen: boolean
  /** When the idle clock started: the first idle observation or the latest report; undefined while active. */
  idleSince: number | undefined
  /** When the session was armed (the `work` trigger): not used for gating; persisted so the HUD uptime survives reloads. */
  armedAtMs: number
  /** Wake count driving the empty-belt rotation (`beltStepFor` wraps it); advanced at wake claim. */
  stepIndex: number
  /** Durable model health: which model may carry the next wake and which are cooling down. */
  health: WorkModelHealth
  /** Consecutive exhausted-hunt reports; drives immediate next-belt wakes until a full pass is clean. */
  exhaustedStreak: number
  /**
   * Belt length resolved for this session's last wake (in-memory only, not persisted): the
   * exhausted rule counts a full pass against the belt the session actually runs.
   */
  beltLength?: number
}

export function createWorkLoopWatcher(deps: WorkLoopWatcherDeps): WorkLoopWatcher {
  const sessions = new Map<string, WorkWatchState>()
  /** String() of the last reported idle-probe failure per session; an identical repeat stays silent until a probe succeeds. */
  const lastIdleProbeError = new Map<string, string>()
  /** String() of the last reported invalid-record failure per session; hydrate runs every tick, so one corrupt record must not spam. A valid record (or a clean scan) clears it. */
  const lastInvalidRecordError = new Map<string, string>()
  const warnInvalidRecordOnce = (sessionID: string): void => {
    const signature = String(new Error("goal work-loop record has invalid shape"))
    if (lastInvalidRecordError.get(sessionID) === signature) return
    lastInvalidRecordError.set(sessionID, signature)
    log.warn("goal work-loop state record invalid", { sessionID, error: signature })
  }
  /** Per-session write chains: transitions land in storage in the order they happened here. */
  const chains = new Map<string, Promise<void>>()
  /**
   * Per-session mutation epoch: every queued storage write bumps it. A hydrate scan compares
   * against the epoch it saw when the scan started, so a write that starts or finishes while
   * the scan is in flight is never overwritten by the older snapshot (its chain may already
   * have settled by the time the merge runs).
   */
  const epochs = new Map<string, number>()
  /** Events received before a restore produced an arm, kept in arrival order per session. */
  // arm/stop clear a session's queue so older events cannot leak into a newer intent.
  const pendingEvents = new Map<string, Array<() => void>>()
  let hydrationDepth = 0
  // Replay invokes the same public callbacks; this flag keeps them from queueing again.
  let replayingEvents = false
  const deferEvent = (sessionID: string, event: () => void): boolean => {
    if (replayingEvents || sessions.has(sessionID) || hydrationDepth === 0) return false
    const events = pendingEvents.get(sessionID) ?? []
    events.push(event)
    pendingEvents.set(sessionID, events)
    return true
  }
  const replayEvents = (restoreSucceeded: boolean): void => {
    replayingEvents = true
    try {
      for (const [sessionID, events] of pendingEvents) {
        if (!sessions.has(sessionID)) {
          // Another restore may still produce the arm. Only a successful final restore proves absence;
          // a failed scan must leave the event queued for the next restore.
          if (restoreSucceeded && hydrationDepth === 0) pendingEvents.delete(sessionID)
          continue
        }
        pendingEvents.delete(sessionID)
        for (const event of events) event()
      }
    } finally {
      replayingEvents = false
    }
  }
  /** Defaulted once: every report site is a plain call, not an optional-chain decision. */
  const log = deps.log ?? { warn: (): void => {} }
  let ticking = false
  const probeTimeoutMs = deps.probeTimeoutMs ?? WORK_PROBE_TIMEOUT_MS
  /** Race one host probe/send against the bound; a timeout rejects so the tick can move on and retry. */
  const bounded = async <T>(probe: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        probe,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${probeTimeoutMs}ms`)), Math.min(probeTimeoutMs, 2_147_483_647)) // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  /** Queue one storage write for a session; failures are logged, never thrown into callers. */
  const persist = (sessionID: string, write: () => Promise<void>): Promise<void> => {
    if (!deps.storage) return Promise.resolve()
    epochs.set(sessionID, (epochs.get(sessionID) ?? 0) + 1)
    const previous = chains.get(sessionID) ?? Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(write)
      .then(() => {
        if (chains.get(sessionID) === next) chains.delete(sessionID)
      })
      .catch((error) => {
        // Memory is fresher than storage: the chain stays so hydrate cannot overrule it.
        log.warn("goal work-loop state persist failed", { sessionID, error: errorSignature(error) })
      })
    chains.set(sessionID, next)
    return next
  }
  const saveState = (sessionID: string, state: WorkWatchState): Promise<void> =>
    persist(sessionID, () =>
      deps.storage!.set(keyFor(sessionID), {
        version: 1,
        sessionID,
        reportSeen: state.reportSeen,
        idleSinceMs: state.idleSince,
        armedAtMs: state.armedAtMs,
        stepIndex: state.stepIndex,
        modelHealth: state.health,
        exhaustedStreak: state.exhaustedStreak,
      } satisfies WorkWatchRecord),
    )
  const removeState = (sessionID: string): void => {
    void persist(sessionID, () => deps.storage!.remove(keyFor(sessionID)))
  }
  const hydrate = async (): Promise<void> => {
    if (!deps.storage) return
    hydrationDepth += 1
    let restoreSucceeded = false
    try {
      const stored = new Map<string, WorkWatchState>()
      // The epoch each session had when this scan started: anything newer is not in the snapshot.
      const epochAtScan = new Map(epochs)
      const invalidSessions = new Set<string>()
      let after: string | undefined
      const seenCursors = new Set<string>()
      do {
        const page = await deps.storage.scan({ prefix: RECORD_PREFIX, limit: 200, ...(after ? { after } : {}) })
        for (const entry of page.entries) {
          const record = parseRecord(entry.key, entry.value)
          if (record) {
            stored.set(record.sessionID, { reportSeen: record.reportSeen, idleSince: record.idleSinceMs, armedAtMs: record.armedAtMs, stepIndex: record.stepIndex ?? 0, health: record.modelHealth ?? EMPTY_MODEL_HEALTH, exhaustedStreak: record.exhaustedStreak ?? 0 })
            lastInvalidRecordError.delete(record.sessionID)
          } else {
            // A corrupt record is not proof of a stop (which removes the key): warn once, and
            // shield only this session below so its live arm survives, never every absent arm.
            invalidSessions.add(entry.key.slice(RECORD_PREFIX.length))
            warnInvalidRecordOnce(entry.key.slice(RECORD_PREFIX.length))
          }
        }
        after = advanceScanCursor(after, page.next, seenCursors)
      } while (after)
      // A session with a write still in flight owns fresher truth than this scan; so does one
      // whose write started or completed after the scan began. Leave both alone.
      const unchangedSinceScan = (sessionID: string): boolean => (epochs.get(sessionID) ?? 0) === (epochAtScan.get(sessionID) ?? 0)
      for (const [sessionID, state] of stored) {
        if (!chains.has(sessionID) && unchangedSinceScan(sessionID)) sessions.set(sessionID, state)
      }
      // A scan with no invalid record re-arms the invalid-record report for every session.
      if (invalidSessions.size === 0) lastInvalidRecordError.clear()
      // Disarm sessions whose record is gone (a deliberate stop removes the key): a corrupt
      // record shields only its own session, so it cannot resurrect an unrelated stopped arm.
      for (const sessionID of [...sessions.keys()]) {
        if (stored.has(sessionID) || chains.has(sessionID) || !unchangedSinceScan(sessionID) || invalidSessions.has(sessionID)) continue
        sessions.delete(sessionID)
        lastInvalidRecordError.delete(sessionID)
      }
      restoreSucceeded = true
    } catch (error) {
      log.warn("goal work-loop state restore failed", { error: errorSignature(error) })
    } finally {
      hydrationDepth -= 1
      replayEvents(restoreSucceeded)
    }
  }
  const arm = (sessionID: string): void => {
    if (!isSessionId(sessionID)) return
    pendingEvents.delete(sessionID)
    lastIdleProbeError.delete(sessionID)
    lastInvalidRecordError.delete(sessionID)
    const state: WorkWatchState = { reportSeen: false, idleSince: undefined, armedAtMs: deps.now(), stepIndex: 0, health: EMPTY_MODEL_HEALTH, exhaustedStreak: 0 }
    sessions.set(sessionID, state)
    void saveState(sessionID, state)
  }
  const notify = (sessionID: string, notice: WorkModelNotice): void => {
    try {
      deps.notify?.(sessionID, notice)
    } catch (error) {
      log.warn("goal work-loop notice failed", { error: errorSignature(error) })
    }
  }
  /**
   * Transcript note for a manual switch, shown the moment the event lands (the host divider only
   * appears at turn end while a session is active). Skipped when the session is idle, where the
   * host divider already shows, and claimed process-wide so one switch notes once however many
   * plugin instances saw the event. Independent of the arm: adoption is the armed part, the note
   * is for whoever is watching the transcript.
   */
  const emitSwitchNote = (sessionID: string, model: ModelRef, previous?: ModelRef): void => {
    const note = deps.noteModelSwitch
    const text = modelSwitchNoteText(previous, model)
    if (!deps.enabled || !note || !text || previous === undefined) return
    if (!claimModelSwitchNote(sessionID, previous, model)) return
    void (async () => {
      try {
        if (await bounded(deps.isIdle(sessionID))) return
        await bounded(note(sessionID, text))
      } catch (error) {
        log.warn("goal work-loop model switch note failed", { sessionID, error: errorSignature(error) })
      }
    })()
  }
  /** Park wakes and tell the user once per outage, not once per re-check. */
  const park = (sessionID: string, state: WorkWatchState, untilMs: number, message: string): void => {
    const shouldNotify = state.health.notified !== true
    state.health = parkWakes(state.health, untilMs)
    if (shouldNotify) notify(sessionID, { level: "warning", title: "Work loop parked", message })
    void saveState(sessionID, state)
  }
  /**
   * Make sure the next wake has a usable model. The session's current model is the source of
   * truth: a model selected by hand clears its own mark, so this only rotates away from a model
   * that failed under us. Returns ok:false when the wake must wait.
   */
  const ensureWakeModel = async (sessionID: string, state: WorkWatchState, now: number): Promise<{ ok: boolean; modelKey?: string }> => {
    const models = deps.models
    if (!models) return { ok: true }
    let current: ModelRef | undefined
    try {
      current = await bounded(models.current(sessionID))
    } catch (error) {
      if (isNotFoundError(error)) {
        // A stop()/re-arm that landed during the read owns the newer intent: leave its write
        // alone and report nothing (the same guard as reconcileLiveModel).
        if (sessions.get(sessionID) !== state) return { ok: false }
        sessions.delete(sessionID)
        lastIdleProbeError.delete(sessionID)
        removeState(sessionID)
        log.warn("goal work-loop model read failed: session not found, disarmed", { sessionID, error: errorSignature(error) })
        return { ok: false }
      }
      // A host read failure is not proof the model is dead: keep the existing wake behavior.
      log.warn("goal work-loop model read failed", { sessionID, error: errorSignature(error) })
      return { ok: true }
    }
    if (!current) return { ok: true }
    // stop()/arm() may have replaced the arm while the host reads were awaited: never write an
    // old state back over a newer one (the send-failure path guards the same way).
    if (sessions.get(sessionID) !== state) return { ok: false }
    const key = modelKey(current)
    // Keep the adopted selection current with the live model (variant included): a switch the
    // event pump missed is adopted here at the latest, and a re-selected model starts clean.
    let health = state.health
    if (health.strikeKey !== undefined && health.strikeKey !== key) {
      // A different model is selected: the old strike count belongs to the old model.
      health = { ...health, strikes: 0, strikeKey: undefined }
    }
    health = syncSelectedModel(health, current)
    if (health !== state.health) {
      state.health = health
      void saveState(sessionID, state)
    }
    const mark = activeMark(state.health.marks, current, now)
    if (!mark) return { ok: true, modelKey: key }

    let catalog: readonly WorkModelInfo[]
    try {
      catalog = await bounded(models.list())
    } catch (error) {
      log.warn("goal work-loop model catalog read failed", { sessionID, error: errorSignature(error) })
      if (sessions.get(sessionID) !== state) return { ok: false }
      park(sessionID, state, now + PARK_RECHECK_MS, "Could not read the model catalog; the loop stays armed and retries in 15 minutes.")
      return { ok: false }
    }
    // A quota/credit failure may be account-wide, so try another provider first; a model that
    // vanished is usually one entry, so stay on its provider.
    const preferOtherProvider = mark.scope === "provider" || mark.reason === "usage limit"
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = pickReplacementModel({ current, models: catalog, marks: state.health.marks, now, preferOtherProvider, allowedModels: deps.workModels })
      if (!next) break
      // Claim before switching: our rotation already toasts, so the event it raises must not also note.
      claimModelSwitchNote(sessionID, current, next)
      try {
        await bounded(models.switchTo(sessionID, next))
      } catch (error) {
        releaseModelSwitchNote(sessionID, current, next)
        log.warn("goal work-loop model switch failed", { sessionID, model: modelKey(next), error: errorSignature(error) })
        if (sessions.get(sessionID) !== state) return { ok: false }
        state.health = {
          ...state.health,
          marks: [...state.health.marks, { key: modelKey(next), scope: "model", untilMs: now + SWITCH_FAIL_COOLDOWN_MS, reason: "switch failed" }],
        }
        continue
      }
      if (sessions.get(sessionID) !== state) return { ok: false }
      const switchedTo = modelKey(next)
      notify(sessionID, { level: "info", title: "Work loop switched model", message: `${key} (${mark.reason}); now using ${switchedTo}.` })
      state.health = adoptModel(state.health, next)
      void saveState(sessionID, state)
      return { ok: true, modelKey: switchedTo }
    }
    if (sessions.get(sessionID) !== state) return { ok: false }
    const earliest = state.health.marks.reduce((min, candidate) => (candidate.untilMs > now && candidate.untilMs < min ? candidate.untilMs : min), now + PARK_RECHECK_MS)
    park(sessionID, state, earliest, `No usable model (${key}: ${mark.reason}). The loop stays armed; top up the account or select a model.`)
    return { ok: false }
  }
  /** One idle probe, reported once per unchanged failure run (it runs on every tick). */
  const probeIdle = async (sessionID: string): Promise<boolean> => {
    try {
      const idle = await bounded(deps.isIdle(sessionID))
      lastIdleProbeError.delete(sessionID)
      return idle
    } catch (error) {
      const fingerprint = errorSignature(error)
      if (lastIdleProbeError.get(sessionID) !== fingerprint) {
        lastIdleProbeError.set(sessionID, fingerprint)
        log.warn("goal work-loop idle probe failed", { sessionID, error: fingerprint })
      }
      return false
    }
  }
  /** Track the idle clock; true exactly when a full idle minute is owed a wake. */
  const idleMinuteElapsed = (sessionID: string, state: WorkWatchState, idle: boolean, now: number): boolean => {
    if (!idle) {
      if (state.idleSince !== undefined) {
        state.idleSince = undefined
        void saveState(sessionID, state)
      }
      return false
    }
    if (state.idleSince === undefined) {
      state.idleSince = now
      void saveState(sessionID, state)
    }
    return now - state.idleSince >= WORK_IDLE_MS
  }
  /** The wake debt as it was before the claim, so a failed send can put it back. */
  interface WakeClaim {
    readonly reportSeen: boolean
    readonly idleSince: number | undefined
    readonly stepIndex: number
  }
  /**
   * The send failed. A deleted session is disarmed for good; a model-level rejection counts a
   * strike and waits a full idle minute instead of hammering the same dead model; anything else
   * restores the owed wake for the next tick.
   */
  const settleFailedWake = (sessionID: string, state: WorkWatchState, modelKey: string | undefined, claim: WakeClaim, error: unknown): void => {
    const current = sessions.get(sessionID)
    if (isNotFoundError(error)) {
      // A stop()/re-arm that landed during the send owns the newer intent: leave its write
      // alone and report nothing (the same guard as reconcileLiveModel and ensureWakeModel).
      if (current !== state) return
      sessions.delete(sessionID)
      removeState(sessionID)
      log.warn("goal work-loop wake failed: session not found, disarmed", { sessionID, error: errorSignature(error) })
      return
    }
    // stop()/arm() may have replaced the state while the send was in flight: restoring the
    // old debt into a newer arm would make it wake immediately with stale evidence.
    if (current !== state) {
      log.warn("goal work-loop wake failed", { sessionID, error: errorSignature(error) })
      return
    }
    const modelFailure = classifyWorkModelFailure(failureInfoOf(error))
    if (modelFailure !== undefined && modelKey !== undefined) {
      current.health = recordFailure(current.health, modelKey, modelFailure, deps.now())
      current.reportSeen = current.reportSeen || claim.reportSeen
      current.idleSince = deps.now()
      current.stepIndex = claim.stepIndex
      void saveState(sessionID, current)
      log.warn("goal work-loop wake failed on model error", { sessionID, model: modelKey, error: errorSignature(error) })
      return
    }
    // Keep anything newer that landed during the failed send (a fresh report, a new idle stamp).
    // The step rolls back too: the wake never landed, so its step must be re-offered, not skipped.
    current.reportSeen = current.reportSeen || claim.reportSeen
    current.idleSince = current.idleSince ?? claim.idleSince
    current.stepIndex = claim.stepIndex
    current.health = settleWake(current.health)
    void saveState(sessionID, current)
    log.warn("goal work-loop wake failed", { sessionID, error: errorSignature(error) })
  }
  /**
   * The belt this session's wake must use. The armed record is shared across plugin instances,
   * so the instance that happens to tick may run in another project; resolving from the
   * session's own directory keeps the BELT line to checks that project actually has. A failed
   * or timed-out resolve keeps the instance's static belt, which is what every older record had.
   */
  const resolveBelt = async (sessionID: string): Promise<readonly BeltStep[]> => {
    const fallback = deps.belt ?? BELT_STEPS
    if (!deps.beltFor) return fallback
    try {
      return (await bounded(deps.beltFor(sessionID))) ?? fallback
    } catch (error) {
      log.warn("goal work-loop belt resolve failed", { sessionID, error: errorSignature(error) })
      return fallback
    }
  }
  const resolveHandoff = async (sessionID: string): Promise<boolean | undefined> => {
    if (!deps.handoffPendingFor) return undefined
    try { return await bounded(deps.handoffPendingFor(sessionID)) } catch (error) {
      log.warn("goal work-loop handoff resolve failed", { sessionID, error: errorSignature(error) })
      return undefined
    }
  }
  /** Claim the owed wake, send it, and settle a failure without dropping the debt. */
  const dispatchWake = async (sessionID: string, state: WorkWatchState, modelKey: string | undefined, belt: readonly BeltStep[]): Promise<void> => {
    const stepIndex = state.stepIndex
    const hasReport = state.reportSeen
    // Every wake drops the previous turn's context when the host reset is wired: the recap
    // (stating any pending handoff note) and the tree are carried, never the transcript. Retry
    // continue in the carried context, but a stalled cycle's history then rode every later
    // request and the host's slow summary compaction ran once it crossed its threshold -- the
    // opposite of the bounded, cold wake a report gets.
    const reset = deps.resetContext
    const handoffPending = await resolveHandoff(sessionID)
    // stop()/arm() may have replaced the arm while the handoff lookup was in flight: claiming
    // this one would queue its write after that newer intent (resurrecting a stopped record, or
    // clobbering a fresh arm on the next hydrate). Abort before any mutation.
    if (sessions.get(sessionID) !== state) return
    // Remember the session's own belt for the exhausted-hunt rule: a full pass is counted
    // against the belt this session runs, not this instance's project belt.
    state.beltLength = belt.length
    const text = hasReport
      ? reset
        ? workWakeText(sessionID, { stepIndex, belt, handoffPending })
        : workStartText(sessionID, { legacyCleanup: false, stepIndex, belt, handoffPending })
      : reset
        ? workRetryWakeText(sessionID, { stepIndex, belt, handoffPending })
        : workRetryText(sessionID, stepIndex, belt, handoffPending)
    const claim: WakeClaim = { reportSeen: state.reportSeen, idleSince: state.idleSince, stepIndex }
    state.reportSeen = false
    state.idleSince = undefined
    state.stepIndex = stepIndex + 1
    // Attribute a failure of this wake to the model that carries it.
    if (modelKey !== undefined) state.health = beginWake(state.health, modelKey)
    // persist() already warns when a write settles as failed; this bound is the only surface
    // for a write that never settles, where the claim silently lapsing would let a second
    // instance send the same wake. The send still proceeds: the in-memory claim prevents a
    // same-instance duplicate, and a wedged store must not wedge the wake itself.
    await bounded(saveState(sessionID, state)).catch((error) => {
      log.warn("goal work-loop wake claim persist failed", { sessionID, error: errorSignature(error) })
    })
    try {
      // Plugin-side cold reset before every wake, only into the same live arm; a throw rolls the debt back, sends nothing.
      if (reset && sessions.get(sessionID) === state) await bounded(reset(sessionID, workRecap(stepIndex, belt, handoffPending)))
      // stop()/re-arm may have replaced the arm while the claim or reset was in flight: abort the send.
      if (sessions.get(sessionID) !== state) return
      await bounded(deps.send(sessionID, text))
    } catch (error) {
      settleFailedWake(sessionID, state, modelKey, claim, error)
    }
  }
  /**
   * Adopt a live model switch the event pump may have missed (its callback no-ops when this
   * instance has no cached arm), so a switch lands within one tick with no user input. Runs
   * before tick's park skip: a parked loop whose user switched must unpark now, not after a
   * user turn's report clears the park. Returns false once the session is gone.
   */
  const reconcileLiveModel = async (sessionID: string, state: WorkWatchState): Promise<boolean> => {
    const models = deps.models
    if (!models) return true
    let current: ModelRef | undefined
    try {
      current = await bounded(models.current(sessionID))
    } catch (error) {
      // A failed read changes nothing here; ensureWakeModel reports it at wake time.
      if (isNotFoundError(error)) {
        // A gone session can never wake; ending the loop here matches the wake path, but it must
        // say so rather than disarm quietly. A stop()/re-arm that landed during the read owns the
        // newer intent: leave its write alone and report nothing.
        if (sessions.get(sessionID) !== state) return false
        sessions.delete(sessionID)
        lastIdleProbeError.delete(sessionID)
        removeState(sessionID)
        log.warn("goal work-loop model read failed: session not found, disarmed", { sessionID, error: errorSignature(error) })
        return false
      }
      return true
    }
    if (!current || sessions.get(sessionID) !== state) return true
    const synced = syncSelectedModel(state.health, current)
    if (synced === state.health) return true
    state.health = synced
    void saveState(sessionID, state)
    return true
  }
  const tick = async (): Promise<void> => {
    if (!deps.enabled || ticking) return
    ticking = true
    try {
      await bounded(hydrate()).catch((error) => {
        log.warn("goal work-loop state restore timed out", { error: errorSignature(error) })
      })
      const now = deps.now()
      for (const sessionID of [...sessions.keys()]) {
        // Reconcile before the park skip: a manual switch (model or variant) adopted here
        // clears the block, so the switch is picked up on this tick with no user input.
        // A session the reconcile proved gone is dropped there; its record is already removed.
        const armed = sessions.get(sessionID)
        if (!armed) continue
        if (!(await reconcileLiveModel(sessionID, armed))) continue
        // Parked: skip every other host read until the block lifts. A model selection or a
        // successful report clears the block earlier, so a manual switch is never delayed.
        if ((sessions.get(sessionID)?.health.blockedUntilMs ?? 0) > now) continue
        const idle = await probeIdle(sessionID)
        // Re-read after the await: `stop` (or a re-`arm`) may have landed while we waited.
        const state = sessions.get(sessionID)
        if (!state || !idleMinuteElapsed(sessionID, state, idle, now)) continue
        const belt = await resolveBelt(sessionID)
        const gate = await ensureWakeModel(sessionID, state, now)
        // These awaits span host calls: a stop()/re-arm during them must not wake the old arm.
        if (!gate.ok || sessions.get(sessionID) !== state) continue
        await dispatchWake(sessionID, state, gate.modelKey, belt)
      }
    } finally {
      ticking = false
    }
  }
  const watcher: WorkLoopWatcher = {
    arm,
    stop: (sessionID) => {
      pendingEvents.delete(sessionID)
      sessions.delete(sessionID)
      lastIdleProbeError.delete(sessionID)
      lastInvalidRecordError.delete(sessionID)
      removeState(sessionID)
    },
    noteActive: (sessionID) => {
      if (deferEvent(sessionID, () => watcher.noteActive(sessionID))) return
      const state = sessions.get(sessionID)
      if (!state || state.idleSince === undefined) return
      // The tick probe would clear the clock on its next pass, but that left the HUD counting
      // past the target for as long as a tick was in flight or a probe misread the turn. The
      // execution-started event is the moment the session went active, so the countdown is
      // replaced by the armed state right then; the next idle minute re-arms from scratch.
      state.idleSince = undefined
      void saveState(sessionID, state)
    },
    noteReport: (sessionID, text) => {
      if (deferEvent(sessionID, () => watcher.noteReport(sessionID, text))) return
      const state = sessions.get(sessionID)
      if (state) {
        state.reportSeen = true
        // A report is proof the model works: drop its mark and any park. The pending wake is
        // the usual key; after a failure it was consumed, so fall back to the model that failed.
        state.health = confirmModel(state.health, state.health.pendingKey ?? state.health.strikeKey)
        // Each empty report owes the next belt step as soon as idle; a fresh report restarts the
        // clock instead of inheriting a stale due stamp from a cycle that already woke.
        const exhausted = isExhaustedWorkReport(text)
        state.exhaustedStreak = exhausted ? state.exhaustedStreak + 1 : 0
        state.idleSince = exhaustedWakeDue(state.exhaustedStreak, state.beltLength ?? (deps.belt ?? BELT_STEPS).length) ? deps.now() - WORK_IDLE_MS : deps.now()
        void saveState(sessionID, state)
      }
    },
    noteFailure: (sessionID, error) => {
      if (deferEvent(sessionID, () => watcher.noteFailure(sessionID, error))) return
      const state = sessions.get(sessionID)
      if (!state) return
      // Only attribute a failure to a wake we sent: a user turn on the same tab is not ours.
      const key = state.health.pendingKey
      if (key === undefined) return
      const failure = classifyWorkModelFailure(error)
      state.health = failure ? recordFailure(state.health, key, failure, deps.now()) : settleWake(state.health)
      void saveState(sessionID, state)
    },
    noteModelSelected: (sessionID, model, previous) => {
      if (deferEvent(sessionID, () => watcher.noteModelSelected(sessionID, model, previous))) {
        // The transcript note is independent of the arm and must not wait for the restore.
        emitSwitchNote(sessionID, model, previous)
        return
      }
      const state = sessions.get(sessionID)
      if (state) {
        // A selected model starts clean: a manual switch always wins over our health record.
        state.health = adoptModel(state.health, model)
        void saveState(sessionID, state)
      }
      if (!replayingEvents) emitSwitchNote(sessionID, model, previous)
    },
    isArmed: (sessionID) => sessions.has(sessionID),
    snapshot: (sessionID) => {
      const state = sessions.get(sessionID)
      if (!state) return undefined
      return { armed: true, armedAtMs: state.armedAtMs, reportSeen: state.reportSeen, ...(state.idleSince === undefined ? {} : { idleSinceMs: state.idleSince }), ...(state.health.blockedUntilMs === undefined ? {} : { blockedUntilMs: state.health.blockedUntilMs }) }
    },
    hydrate,
    tick,
  }
  return watcher
}

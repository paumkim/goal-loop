/** Event pump: subscribes to the server event stream and captures per-session reports. */
import type { Plugin } from "@opencode/plugin"
import type { FailureInfo, ModelRef } from "../../core/foundation/types.ts"
import type { Logger } from "../../runtime/ports.ts"
import type { GoalController } from "../../runtime/controller.ts"
import type { BackgroundTracker } from "../../runtime/background.ts"
import type { AutoCompactor } from "../../runtime/compactor.ts"
import type { ServerEvent } from "../../runtime/events.ts"
import { systemClock } from "../../runtime/ports.ts"
import { abortableSleep } from "../../core/foundation/abort-sleep.ts"
import { createRouter } from "../../runtime/events.ts"
import { extractSessionReportText, saveSessionReport } from "../../runtime/session-reports.ts"

export interface EventPumpDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly lifetime: AbortController
  readonly controller: GoalController
  readonly background: BackgroundTracker
  readonly compactor: AutoCompactor
  /**
   * A session summary report was just persisted from a successful terminal turn; the work-loop
   * watcher reads this as "the cycle genuinely finished". Failed or interrupted turns never fire
   * it: their text is still stored for the parent, but a stalled turn must not read as done.
   */
  readonly onSessionReport?: (sessionID: string) => void
  /**
   * A session turn failed with the provider's error. The work-loop watcher rotates away from a
   * model whose quota, credit or availability is gone; other failures are ignored there.
   */
  readonly onSessionFailure?: (sessionID: string, error: FailureInfo | undefined) => void
  /** The session selected a model (manual switch or the work loop's own rotation). */
  readonly onSessionModelSelected?: (sessionID: string, model: ModelRef) => void
  /**
   * A session was deleted; wiring-owned session-keyed maps drop their entries for it, so they do
   * not grow one entry per deleted session for the life of the plugin. The pump's own report
   * dedupe mark is forgotten regardless of whether this callback is wired.
   */
  readonly onSessionDeleted?: (sessionID: string) => void
}

export function startEventPump(deps: EventPumpDeps): void {
  const { ctx, log, probe, lifetime, controller, background, compactor, onSessionReport, onSessionFailure, onSessionModelSelected, onSessionDeleted } = deps
  // ---- event pump with reconnect
  const route = createRouter({ controller, background, log, compactor })
  const terminalTypes = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"])
  // sessionID -> identity of the last terminal event whose report was *persisted*. Keying on the turn's
  // event identity (not wall time) lets a new turn capture even seconds after the previous one, while a
  // replayed terminal event for the same turn is still ignored. The mark is written only after the save
  // succeeds, so a transient storage failure leaves the turn capturable on a replay instead of losing it
  // forever to a dedup hit on a report that was never stored.
  const lastSessionReport = new Map<string, string>()
  // A deleted session can never capture another report, so its dedupe mark is dead weight — and
  // the mark map otherwise keeps one entry per session that ever ended a turn. Forget it here,
  // and let the wiring drop its own session-keyed maps the same way. A failing callback must
  // never take the pump down with it.
  const forgetDeletedSession = (event: ServerEvent): void => {
    if (event.type !== "session.deleted") return
    const data = event.data as { sessionID?: unknown } | undefined
    const sessionID = typeof data?.sessionID === "string" ? data.sessionID : ""
    if (!sessionID) return
    lastSessionReport.delete(sessionID)
    try {
      onSessionDeleted?.(sessionID)
    } catch (error) {
      log.warn("session cleanup callback failed", { sessionID, error: String(error) })
    }
  }
  /**
   * Forward the provider error of a failed turn to the work-loop watcher. It attributes the
   * error to the wake it sent and rotates only on model-level classes; everything else is its
   * call. A throwing callback must never take the event pump down.
   */
  const forwardSessionFailure = (event: ServerEvent): void => {
    if (event.type !== "session.execution.failed" || !onSessionFailure) return
    const data = event.data as { sessionID?: unknown; error?: unknown } | undefined
    const sessionID = typeof data?.sessionID === "string" ? data.sessionID : ""
    if (!sessionID) return
    try {
      onSessionFailure(sessionID, data?.error as FailureInfo | undefined)
    } catch (error) {
      log.warn("session failure callback failed", { sessionID, error: String(error) })
    }
  }
  /** Forward a model selection so the work loop adopts it instead of overriding it. */
  const forwardModelSelected = (event: ServerEvent): void => {
    if (event.type !== "session.model.selected" || !onSessionModelSelected) return
    const data = event.data as { sessionID?: unknown; model?: unknown } | undefined
    const sessionID = typeof data?.sessionID === "string" ? data.sessionID : ""
    const model = data?.model as { id?: unknown; providerID?: unknown; variant?: unknown } | undefined
    if (!sessionID || typeof model?.id !== "string" || typeof model?.providerID !== "string") return
    try {
      onSessionModelSelected(sessionID, {
        id: model.id,
        providerID: model.providerID,
        ...(typeof model.variant === "string" ? { variant: model.variant } : {}),
      })
    } catch (error) {
      log.warn("session model callback failed", { sessionID, error: String(error) })
    }
  }
  const captureSessionReport = async (event: ServerEvent): Promise<void> => {    if (probe || !terminalTypes.has(event.type)) return
    const data = event.data as { sessionID?: unknown } | undefined
    const sessionID = typeof data?.sessionID === "string" ? data.sessionID : ""
    if (!sessionID) return
    const turnKey = event.id ?? (typeof event.durable?.seq === "number" ? `seq:${event.durable.seq}` : undefined)
    if (turnKey !== undefined && lastSessionReport.get(sessionID) === turnKey) return
    let messages: unknown
    try {
      messages = await ctx.session.context({ sessionID } as Parameters<typeof ctx.session.context>[0])
    } catch (error) {
      log.warn("session report context read failed", { sessionID, error: String(error) })
      return
    }
    const text = extractSessionReportText(messages as readonly unknown[])
    if (!text) return
    try {
      await saveSessionReport(ctx.storage, { sessionID, at: systemClock.now(), text }, undefined, (error) =>
        log.warn("session report has invalid shape", { error: String(error) }),
      )
    } catch (error) {
      log.warn("session report capture failed", { sessionID, error: String(error) })
      return
    }
    if (turnKey !== undefined) lastSessionReport.set(sessionID, turnKey)
    // Only a succeeded turn is a finished cycle. A failed/interrupted turn may still carry text
    // (an error explanation), but treating it as a report would let the work watcher reset the
    // context of a session that stalled mid-cycle.
    if (event.type === "session.execution.succeeded") onSessionReport?.(sessionID)
    // Capture is storage-only. The host already folds a finished child's <background-result> into the
    // parent's next request, so steering a MESSAGE_WAKE_TEXT here duplicated that notification (once per
    // plugin instance). The report stays pullable through goal_msg_read / goal_session_reports.
  }
  void (async () => {
    let backoff = 500
    while (!lifetime.signal.aborted) {
      try {
        for await (const event of ctx.event.subscribe({ signal: lifetime.signal })) {
          backoff = 500
          route(event as ServerEvent)
          forgetDeletedSession(event as ServerEvent)
          forwardSessionFailure(event as ServerEvent)
          forwardModelSelected(event as ServerEvent)
          await captureSessionReport(event as ServerEvent)
        }
      } catch (error) {
        if (lifetime.signal.aborted) break
        log.warn("event stream dropped; reconnecting", { error: String(error) })
      }
      await abortableSleep(backoff, lifetime.signal)
      backoff = Math.min(backoff * 2, 15_000)
    }
  })()
}

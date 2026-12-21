/** Event pump: subscribes to the server event stream and captures per-session reports. */
import { errorSignature } from "../../core/errors/index.ts"
import { safeField, stringField } from "../../core/foundation/safe-field.ts"
import type { Plugin } from "@opencode/plugin"
import type { FailureInfo, ModelRef } from "../../core/foundation/types.ts"
import type { Logger } from "../../runtime/ports.ts"
import type { BackgroundTracker } from "../../runtime/background.ts"
import type { AutoCompactor } from "../../runtime/compactor.ts"
import type { ServerEvent } from "../../runtime/events.ts"
import { systemClock } from "../../runtime/ports.ts"
import { abortableSleep } from "../../core/foundation/abort-sleep.ts"
import { isSessionId } from "../../core/coordinator/coordinator-wait.ts"
import { removeSessionHandoff } from "../goal-loop/work-directive.ts"
import { hasRecentReportKey, rememberReportKey } from "../goal-loop/work-report-keys.ts"
import { createRouter } from "../../runtime/events.ts"
import { extractSessionReportText, saveSessionReport } from "../../runtime/session-reports.ts"
import type { ResearchMode, ResearchModeStore } from "../../runtime/research-mode.ts"
import { isNoResearchFindingReport, RESEARCH_FINDING_PREFIX, RESEARCH_REPORT_MAX_CHARS } from "../../runtime/research-backlog.ts"

export interface EventPumpDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly lifetime: AbortController
  readonly background: BackgroundTracker
  readonly compactor: AutoCompactor
  /**
   * A session summary report was just persisted from a successful terminal turn; the work-loop
   * watcher reads this as "the cycle genuinely finished". Failed or interrupted turns never fire
   * it: their text is still stored for the parent, but a stalled turn must not read as done.
   * The optional terminal turn key lets the watcher suppress replayed reports.
   */
  readonly onSessionReport?: (sessionID: string, text?: string, turnKey?: string) => void
  /** Durable research-only state shared with the prompt/generate hooks. */
  readonly researchMode?: ResearchModeStore
  /** File one structured finding after a successful research-first turn; the next prompt or wake owns cleanup. */
  readonly onResearchReport?: (sessionID: string, text: string, generation?: number) => Promise<void>
  /**
   * A session just started executing. The work-loop watcher drops its idle clock on this, so
   * the stripe replaces the idle countdown with the armed state the moment the session goes
   * active instead of counting past the target until a tick probe notices.
   */
  readonly onSessionActive?: (sessionID: string) => void
  /**
   * A session turn failed with the provider's error. The work-loop watcher rotates away from a
   * model whose quota, credit or availability is gone; other failures are ignored there.
   */
  readonly onSessionFailure?: (sessionID: string, error: FailureInfo | undefined) => void
  /** The session selected a model (manual switch or the work loop's own rotation); `previous` is what it switched from, when the host reports it. */
  readonly onSessionModelSelected?: (sessionID: string, model: ModelRef, previous?: ModelRef) => void
  /**
   * A session was deleted; wiring-owned session-keyed maps drop their entries for it, so they do
   * not grow one entry per deleted session for the life of the plugin. The pump's own report
   * dedupe mark is forgotten regardless of whether this callback is wired.
   */
  readonly onSessionDeleted?: (sessionID: string) => void
  /** Unique-event observer for forward-only features such as repo-local usage tracking. */
  readonly onEvent?: (event: ServerEvent) => void | Promise<void>
}

export function startEventPump(deps: EventPumpDeps): void {
  const { ctx, log, probe, lifetime, background, compactor, onSessionReport, researchMode, onResearchReport, onSessionActive, onSessionFailure, onSessionModelSelected = () => undefined, onSessionDeleted = () => undefined, onEvent } = deps
  const terminalTypes = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"])
  // sessionID -> bounded terminal-event keys whose reports were *persisted*. Keying on the turn's
  // event identity (not wall time) lets new turns capture while replays of any recent turn are ignored.
  // Marks are written only after the save succeeds, so a transient failure leaves the turn capturable.
  const recentSessionReports = new Map<string, string[]>()
  // A deleted session can never capture another report, so its dedupe history is dead weight — and
  // the map otherwise keeps one entry per session that ever ended a turn. Forget it here,
  // and let the wiring drop its own session-keyed maps the same way. A failing callback must
  // never take the pump down with it.
  const forgetDeletedSession = (event: ServerEvent): void => {
    if (safeField(event, "type") !== "session.deleted") return
    const sessionID = safeField(safeField(event, "data"), "sessionID")
    if (!isSessionId(sessionID)) return
    recentSessionReports.delete(sessionID)
    const eventDirectory = stringField(safeField(event, "location"), "directory")
    if (!probe) void removeSessionHandoff(eventDirectory ?? ctx.location.directory, sessionID).then(undefined, (error) => log.warn("session handoff cleanup failed", { sessionID, error: errorSignature(error) }))
    try {
      onSessionDeleted(sessionID)
    } catch (error) {
      log.warn("session cleanup callback failed", { sessionID, error: errorSignature(error) })
    }
  }
  /** An execution start replaces the work loop's idle countdown at once; see `onSessionActive`. */
  const forwardExecutionStarted = (event: ServerEvent): void => {
    if (probe || safeField(event, "type") !== "session.execution.started") return
    const sessionID = safeField(safeField(event, "data"), "sessionID")
    if (!isSessionId(sessionID)) return
    try {
      onSessionActive?.(sessionID)
    } catch (error) {
      log.warn("session active callback failed", { sessionID, error: errorSignature(error) })
    }
  }
  /** A model selection (manual switch or the work loop's own rotation) is adopted by the work loop. */
  const forwardModelSelected = (event: ServerEvent): void => {
    if (safeField(event, "type") !== "session.model.selected") return
    const data = (safeField(event, "data") ?? {}) as Record<string, unknown>
    const refOf = (value: unknown): ModelRef | undefined => {
      const ref = (value ?? {}) as Record<string, unknown>
      const id = stringField(ref, "id")
      const providerID = stringField(ref, "providerID")
      return id === undefined || providerID === undefined ? undefined : { id, providerID, variant: stringField(ref, "variant") }
    }
    const model = refOf(safeField(data, "model"))
    const selectedSessionID = stringField(data, "sessionID")
    if (model === undefined || selectedSessionID === undefined) return
    try {
      onSessionModelSelected(selectedSessionID, model, refOf(safeField(data, "previous")))
    } catch (error) {
      log.warn("session model callback failed", { sessionID: selectedSessionID, error: errorSignature(error) })
    }
  }
  // ---- event pump with reconnect
  const route = createRouter({
    background,
    log,
    compactor,
    onExecutionFailed: onSessionFailure,
    onEvent: (event) => {
      // Pump-side observers must share the router's replay window; otherwise a reconnect can
      // restart the idle clock or repeat session cleanup for an event already handled.
      forgetDeletedSession(event)
      forwardExecutionStarted(event)
      forwardModelSelected(event)
      return onEvent?.(event)
    },
  })
  const captureSessionReport = async (event: ServerEvent): Promise<void> => {
    const eventType = safeField(event, "type")
    if (probe || typeof eventType !== "string" || !terminalTypes.has(eventType)) return
    const sessionID = safeField(safeField(event, "data"), "sessionID")
    if (!isSessionId(sessionID)) return
    const seqField = safeField(safeField(event, "durable"), "seq")
    const turnKey = stringField(event, "id") ?? (typeof seqField === "number" ? `seq:${seqField}` : undefined)
    if (turnKey !== undefined && hasRecentReportKey(recentSessionReports.get(sessionID), turnKey)) return
    let research: ResearchMode | undefined
    const researchGeneration = researchMode?.generation(sessionID)
    if (eventType === "session.execution.succeeded" && researchMode) {
      try {
        research = await researchMode.mode(sessionID)
      } catch (error) {
        log.warn("research mode read failed", { sessionID, error: errorSignature(error) })
        return
      }
    }
    let messages: unknown
    try {
      messages = await ctx.session.context({ sessionID } as Parameters<typeof ctx.session.context>[0])
    } catch (error) {
      log.warn("session report context read failed", { sessionID, error: errorSignature(error) })
      return
    }
    const text = extractSessionReportText(messages as readonly unknown[])
    if (!text) return
    try {
      await saveSessionReport(ctx.storage, { sessionID, at: systemClock.now(), text }, undefined, (error) =>
        log.warn("session report has invalid shape", { error: errorSignature(error) }),
      )
    } catch (error) {
      log.warn("session report capture failed", { sessionID, error: errorSignature(error) })
      return
    }
    if (eventType === "session.execution.succeeded" && research) {
      if (research === "research-first") {
        if (!onResearchReport) {
          log.warn("research finding capture unavailable", { sessionID })
        } else try {
          if (await researchMode!.mode(sessionID) !== research || researchMode!.generation(sessionID) !== researchGeneration) return
          const researchText = extractSessionReportText(messages as readonly unknown[], RESEARCH_REPORT_MAX_CHARS) ?? text
          if (!researchText.includes(RESEARCH_FINDING_PREFIX) && !isNoResearchFindingReport(researchText)) {
            // A format miss must still reach the watcher below: swallowing the report here
            // left the fallback unset, so the loop re-researched every idle minute forever.
            // The implementation wake carries the turn's own text; progression beats a
            // perfect filing the agent already failed to produce once.
            log.warn("research-first report has no finding marker or no-finding sentinel; continuing to implementation", { sessionID })
          } else {
            // Once the finding is filed, the report must reach the work watcher even if the
            // research mode was deactivated mid-capture (a wake prompt clears it). The pre-filing
            // generation check above guards against stale turns; the post-filing check here would
            // skip onSessionReport and leave the flow fallback unset, restarting research.
            await onResearchReport(sessionID, researchText, researchGeneration)
          }
        } catch (error) {
          // Filing failed (bad JSON, ledger refused): same rule as a format miss — warn and
          // let the report reach the watcher so the cycle advances instead of looping.
          log.warn("research finding capture failed; continuing to implementation", { sessionID, error: errorSignature(error) })
        }
      }
    }
    if (turnKey !== undefined) recentSessionReports.set(sessionID, rememberReportKey(recentSessionReports.get(sessionID), turnKey))
    // Only a succeeded turn is a finished cycle. A failed/interrupted turn may still carry text
    // (an error explanation), but treating it as a report would let the work watcher reset the
    // context of a session that stalled mid-cycle.
    if (eventType === "session.execution.succeeded") onSessionReport?.(sessionID, text, turnKey)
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
          await captureSessionReport(event as ServerEvent)
        }
      } catch (error) {
        if (lifetime.signal.aborted) break
        log.warn("event stream dropped; reconnecting", { error: errorSignature(error) })
      }
      await abortableSleep(backoff, lifetime.signal)
      backoff = Math.min(backoff * 2, 15_000)
    }
  })()
}

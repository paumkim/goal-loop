import { isRecord } from "../core/foundation/record.ts"
import { safeField, stringField } from "../core/foundation/safe-field.ts"
import { errorSignature } from "../core/errors/index.ts"
import type { FailureInfo } from "../core/foundation/types.ts"
import type { BackgroundTracker } from "./background.ts"
import type { GoalController } from "./controller.ts"
import type { Logger } from "./ports.ts"
import type { AutoCompactor } from "./compactor.ts"

/** Minimal structural view of a server event; payloads are read defensively. */
export interface ServerEvent {
  readonly id?: string
  readonly type: string
  readonly data?: unknown
  /** The host stamps most events with the directory of the session that produced them (OpenCode `location`). */
  readonly location?: { readonly directory?: string }
  /** Monotonic host sequence; used to reject a late event that would move a goal back to an old checkout. */
  readonly durable?: { readonly seq?: number }
}

/** Replay protection holds this many recent event IDs; the cap bounds memory across long sessions. */
const RECENT_ID_CAPACITY = 1024

/** Narrows a destructured payload field to a plain object for nested reads (shell info/metadata). */
const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})

/** Remembers recently seen event IDs so a stream reconnect that replays events cannot double-fire a turn. */
class RecentIds {
  private readonly seen = new Set<string>()
  constructor(private readonly capacity = RECENT_ID_CAPACITY) {}

  /** Returns false if the ID was already seen. */
  add(id: string | undefined): boolean {
    if (!id) return true
    if (this.seen.has(id)) return false
    this.seen.add(id)
    if (this.seen.size > this.capacity) this.seen.delete(this.seen.values().next().value as string)
    return true
  }
}

/**
 * A turn is judged only once its provider stream goes quiet. `session.execution.succeeded` is not that
 * signal: the host can emit it while the final report is still streaming, and judging there reads a
 * half-written report. Streaming deltas and tool calls are the liveness signal; when none arrives for
 * this window the turn has stopped streaming and is ready to judge.
 *
 * Quiet is not finished: a long tool call or a reasoning gap emits no delta while the execution is
 * still in flight, and judging there scores partial work as the turn's report. The execution's own
 * terminal event re-arms this window, so waiting for it loses no turn end.
 */
export const STREAM_IDLE_MS = 400

/** Fans one server event out to the background tracker and the goal controller. */
export function createRouter(input: {
  controller: GoalController
  background: BackgroundTracker
  log: Logger
  compactor: AutoCompactor
  /**
   * Host-authoritative busy probe for the goal owner, spanning a plugin reload (the in-memory tracker
   * cannot). The plugin wires it to the host's busy/idle stamps; tests substitute a fake.
   */
  parentBusy?: (sessionID: string) => Promise<boolean>
  /** A turn failed with the provider's error; the work loop uses it to rotate a dead model. */
  onExecutionFailed?: (sessionID: string, error: FailureInfo | undefined) => void
}) {
  const { controller, background, log, compactor, parentBusy, onExecutionFailed } = input
  const recent = new RecentIds()
  const fail = (error: unknown) => log.error("goal event handler failed", { error: errorSignature(error) })
  /** Pending idle timers, one per session: live streaming or tool work keeps pushing the turn end out. */
  const streamIdle = new Map<string, ReturnType<typeof setTimeout>>()

  /**
   * One safety rule for every handler, sync or async: a throwing handler is reported via `fail` and never
   * propagates into the event stream. Sync throws are caught at call time; async rejections are chained.
   */
  const guard = (fn: () => void | Promise<unknown>) => {
    try {
      const out = fn()
      if (out) void Promise.resolve(out).catch(fail)
    } catch (error) {
      fail(error)
    }
  }

  /** Every token or tool call is activity: push the turn end out by one idle window. */
  const noteStreamActivity = (sessionID: string) => {
    const pending = streamIdle.get(sessionID)
    if (pending !== undefined) clearTimeout(pending)
    const timer = setTimeout(() => {
      streamIdle.delete(sessionID)
      guard(async () => {
        // A quiet stream is not a finished turn. The tracker is fed by terminal events only, so it
        // spans the whole execution including long tools and reasoning gaps; the host stamp adds
        // the reload-proof half. A busy owner re-arms on its next activity or terminal event.
        if (background.executionInFlight(sessionID) || await parentBusy?.(sessionID)) return
        const settled = Promise.resolve(controller.onExecutionSucceeded(sessionID))
        void settled.catch(fail)
        return settled.then(() => controller.onBackgroundDrained(), () => controller.onBackgroundDrained())
      })
    }, STREAM_IDLE_MS)
    // An idle probe must never keep the host process alive.
    ;(timer as { unref?: () => void }).unref?.()
    streamIdle.set(sessionID, timer)
  }

  /** A failed/interrupted/deleted execution has no report to judge; drop its pending idle timer. */
  const stopStream = (sessionID: string) => {
    const pending = streamIdle.get(sessionID)
    if (pending !== undefined) clearTimeout(pending)
    streamIdle.delete(sessionID)
  }

  return (event: ServerEvent) => {
    // Every preamble read goes through safeField: these sit outside the guard, so a throwing getter
    // on id/data/sessionID/location/type/durable used to propagate out of the router into the stream.
    if (!recent.add(stringField(event, "id"))) return
    const data = (safeField(event, "data") ?? {}) as Record<string, unknown>
    const sessionID = stringField(data, "sessionID")
    // A goal belongs to the session that armed it, so the directory that matters is the session's current
    // one, not the directory captured when this plugin instance was set up. The host carries it on the event
    // (top-level `location`) and, for `session.moved`, inside `data.location` too — accept both shapes.
    const locationData = asRecord(safeField(data, "location"))
    const envelopeDirectory = stringField(safeField(event, "location"), "directory")
    const dataDirectory = stringField(locationData, "directory")
    const eventType = stringField(event, "type")
    // For `session.moved` the destination lives in `data.location`. The envelope `location` is stamped from
    // the producer's location at publish time and can be the PRE-move directory (the host bus itself keys the
    // move transition off `data.location`), so prefer the data copy for moves; other events keep the old
    // envelope-first precedence.
    const locationDirectory = eventType === "session.moved" ? (dataDirectory ?? envelopeDirectory) : (envelopeDirectory ?? dataDirectory)
    const seqField = safeField(safeField(event, "durable"), "seq")
    const seq = typeof seqField === "number" && Number.isFinite(seqField) ? seqField : undefined
    if (eventType !== "session.moved" && sessionID && locationDirectory)
      guard(() => controller.noteSessionDirectory(sessionID, locationDirectory, "event", seq))
    switch (eventType) {
      case "session.moved":
        // The goal follows the session: move its record to the new checkout before anything else runs.
        if (sessionID && locationDirectory) guard(() => controller.onSessionMoved(sessionID, locationDirectory, seq))
        return
      case "session.execution.started":
        if (!sessionID) return
        // `execution.started` is not streaming activity; arming the idle judge here can fire before
        // any output or before `execution.succeeded`. Liveness comes from deltas/tool calls and a
        // `execution.succeeded` re-arm. Drop the previous turn's pending window: if it fired now it
        // would judge this new execution mid-turn and could steer a continuation into it.
        stopStream(sessionID)
        return guard(() => {
          background.executionStarted(sessionID)
          controller.onExecutionStarted(sessionID)
        })
      case "session.text.delta":
        if (sessionID) noteStreamActivity(sessionID)
        return
      case "session.tool.called":
        if (!sessionID) return
        noteStreamActivity(sessionID)
        return guard(() => controller.onToolCalled(sessionID))
      case "session.execution.succeeded":
        if (!sessionID) return
        // The provider stream stopped; the idle timer owns judging that turn. A terminal event may arrive
        // before the last token, so it must never trigger a verdict itself — that is the silent fallback
        // this path replaces. Clear any timer armed earlier and re-arm a fresh idle window measured from
        // when execution actually finished, so judging needs stream-quiet.
        stopStream(sessionID)
        noteStreamActivity(sessionID)
        guard(() => background.executionEnded(sessionID))
        return guard(() => controller.onBackgroundDrained())
      case "session.execution.failed": {
        if (!sessionID) return
        stopStream(sessionID)
        const failure = safeField(data, "error") as FailureInfo | undefined
        guard(() => {
          background.executionEnded(sessionID)
          controller.onExecutionFailed(sessionID, failure)
          onExecutionFailed?.(sessionID, failure)
        })
        return guard(() => controller.onBackgroundDrained())
      }
      case "session.execution.interrupted":
        if (!sessionID) return
        stopStream(sessionID)
        guard(() => {
          background.executionEnded(sessionID)
          controller.onExecutionInterrupted(sessionID, errorSignature(safeField(data, "reason") ?? "user"))
        })
        return guard(() => controller.onBackgroundDrained())
      case "session.created":
        if (sessionID) {
          const parent = stringField(data, "parentID")
          guard(() => background.sessionCreated(sessionID, parent))
        }
        return
      case "session.deleted":
        if (!sessionID) return
        stopStream(sessionID)
        guard(() => {
          background.sessionDeleted(sessionID)
          controller.onSessionDeleted(sessionID)
        })
        return guard(() => controller.onBackgroundDrained())
      case "session.compaction.ended":
        if (!sessionID) return
        return guard(() => compactor.noteCompactionEnded(sessionID, true))
      case "session.compaction.failed":
        if (sessionID)
          guard(() => {
            const rawError = safeField(data, "error")
            const rawMessage = isRecord(rawError) ? safeField(rawError, "message") : undefined
            const message =
              typeof rawError === "string"
                ? rawError
                : typeof rawMessage === "string"
                  ? rawMessage
                  : undefined
            compactor.noteCompactionEnded(sessionID, false, message)
          })
        return
      case "shell.created": {
        // Mirror shell.updated: the id/owner/status may ride `info` or the event's top-level `data`.
        // Reading only `info` dropped a created event whose id lived at the top level — the shell never
        // registered, so busy() undercounted and the evaluator could run while a shell was still live.
        // Every field read goes through safeField: a throwing getter on info/status/metadata used to
        // escape the router (outside the guard) or skip the tracker call (inside it).
        const info = asRecord(safeField(data, "info") ?? data)
        const createdId = stringField(info, "id") ?? stringField(data, "id")
        const owner = safeField(asRecord(safeField(info, "metadata")), "sessionID") ?? safeField(asRecord(safeField(data, "metadata")), "sessionID")
        if (createdId) guard(() => background.shellCreated(createdId, errorSignature(safeField(info, "status") ?? safeField(data, "status") ?? ""), owner))
        return
      }
      case "shell.updated": {
        const info = asRecord(safeField(data, "info") ?? data)
        const id = stringField(info, "id") ?? stringField(data, "id")
        const owner = safeField(asRecord(safeField(info, "metadata")), "sessionID") ?? safeField(asRecord(safeField(data, "metadata")), "sessionID")
        if (id) guard(() => background.shellUpdated(id, errorSignature(safeField(info, "status") ?? safeField(data, "status") ?? ""), owner))
        return guard(() => controller.onBackgroundDrained())
      }
      case "shell.exited":
      case "shell.deleted": {
        // Exited/deleted always ends the shell, regardless of any status field on the event.
        const info = asRecord(safeField(data, "info"))
        const id = stringField(data, "id") ?? stringField(info, "id")
        if (id) guard(() => background.shellEnded(id))
        return guard(() => controller.onBackgroundDrained())
      }
    }
  }
}

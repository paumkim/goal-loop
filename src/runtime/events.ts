import { isRecord } from "../core/foundation/record.ts"
import { safeField, stringField } from "../core/foundation/safe-field.ts"
import { errorSignature } from "../core/errors/index.ts"
import type { FailureInfo } from "../core/foundation/types.ts"
import type { BackgroundTracker } from "./background.ts"
import type { Logger } from "./ports.ts"
import type { AutoCompactor } from "./compactor.ts"

/** Minimal structural view of a server event; payloads are read defensively. */
export interface ServerEvent {
  readonly id?: string
  readonly type: string
  readonly created?: number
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

/** Fans one server event out to the background tracker and the compaction notices. */
export function createRouter(input: {
  background: BackgroundTracker
  log: Logger
  compactor: AutoCompactor
  /** A turn failed with the provider's error; the work loop uses it to rotate a dead model. */
  onExecutionFailed?: (sessionID: string, error: FailureInfo | undefined) => void
  /** Unique-event observer for forward-only features; called after replay dedup and guarded like other handlers. */
  onEvent?: (event: ServerEvent) => void | Promise<void>
}) {
  const { background, log, compactor, onExecutionFailed, onEvent } = input
  const recent = new RecentIds()
  const fail = (error: unknown) => log.error("goal event handler failed", { error: errorSignature(error) })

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

  return (event: ServerEvent) => {
    // Every preamble read goes through safeField: these sit outside the guard, so a throwing getter
    // on id/data/sessionID/type used to propagate out of the router into the stream.
    if (!recent.add(stringField(event, "id"))) return
    if (onEvent) guard(() => onEvent(event))
    const data = (safeField(event, "data") ?? {}) as Record<string, unknown>
    const sessionID = stringField(data, "sessionID")
    const eventType = stringField(event, "type")
    switch (eventType) {
      case "session.execution.started":
        if (!sessionID) return
        return guard(() => background.executionStarted(sessionID))
      case "session.execution.succeeded":
        if (!sessionID) return
        return guard(() => background.executionEnded(sessionID))
      case "session.execution.failed": {
        if (!sessionID) return
        const failure = safeField(data, "error") as FailureInfo | undefined
        guard(() => {
          background.executionEnded(sessionID)
          onExecutionFailed?.(sessionID, failure)
        })
        return
      }
      case "session.execution.interrupted":
        if (!sessionID) return
        return guard(() => background.executionEnded(sessionID))
      case "session.created": {
        if (!sessionID) return
        const parent = stringField(data, "parentID")
        return guard(() => background.sessionCreated(sessionID, parent))
      }
      case "session.deleted":
        if (!sessionID) return
        return guard(() => background.sessionDeleted(sessionID))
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
        return
      }
      case "shell.exited":
      case "shell.deleted": {
        // Exited/deleted always ends the shell, regardless of any status field on the event.
        const info = asRecord(safeField(data, "info"))
        const id = stringField(data, "id") ?? stringField(info, "id")
        if (id) guard(() => background.shellEnded(id))
        return
      }
    }
  }
}

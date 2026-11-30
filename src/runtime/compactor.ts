import { truncate } from "../core/ui/format.ts"
import type { Clock, EmitterPort, Logger } from "./ports.ts"

interface CompactorDeps {
  readonly emitter: EmitterPort
  readonly clock: Clock
  readonly log: Logger
}

export class AutoCompactor {
  private readonly inFlight = new Map<string, number>()

  constructor(private readonly deps: CompactorDeps) {}

  /** Mark the session as compacting; idempotent. */
  noteCompactionStarted(sessionID: string): void {
    this.inFlight.set(sessionID, this.deps.clock.now())
  }

  /** Clear the in-flight marker; on failure, notify. */
  noteCompactionEnded(sessionID: string, ok: boolean, error?: string): void {
    this.inFlight.delete(sessionID)
    this.deps.log.info("auto-compact: compaction ended", { sessionID, ok, ...(error ? { error } : {}) })
    if (ok) return
    this.deps.emitter.notice({
      sessionID,
      kind: "compact",
      level: "warning",
      title: "Auto-compact failed",
      message: truncate(error ?? "unknown error", 160),
    })
  }

  /** Forget all markers for a deleted session. */
  onSessionDeleted(sessionID: string): void {
    this.inFlight.delete(sessionID)
  }
}

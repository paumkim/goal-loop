import { truncate } from "../core/ui/format.ts"
import type { EmitterPort, Logger } from "./ports.ts"

interface CompactorDeps {
  readonly emitter: EmitterPort
  readonly log: Logger
}

/** Host-compaction lifecycle notices. The host owns compaction; this only reports its outcome. */
export class AutoCompactor {
  constructor(private readonly deps: CompactorDeps) {}

  /** Report the host's compaction outcome; a failure notifies the session. */
  noteCompactionEnded(sessionID: string, ok: boolean, error?: string): void {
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
}

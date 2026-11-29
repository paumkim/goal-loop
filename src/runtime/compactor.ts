/**
 * Plugin-managed compaction at loop-iteration boundaries only. The plugin does not run its own token
 * threshold: the host's `compaction.auto` / `compaction.buffer` owns context-window compaction, and a
 * boundary request gives each new loop version a fresh conversation regardless of window occupancy.
 *
 * All guards are timestamp-based; the compactor keeps no timers alive.
 */
import { BOUNDARY_MIN_TOKENS, COMPACT_COOLDOWN_MS } from "../core/constants.ts"
import { estimateContextTokens } from "../core/context-size.ts"
import type { GoalConfig } from "../core/config.ts"
import { errorMessage } from "../core/errors.ts"
import { truncate } from "../core/format.ts"
import type { Clock, EmitterPort, Logger } from "./ports.ts"

interface CompactorDeps {
  readonly config: GoalConfig
  readonly compact: (sessionID: string, opts?: { cold?: boolean }) => Promise<void>
  readonly context: (sessionID: string) => Promise<readonly unknown[]>
  readonly emitter: EmitterPort
  readonly clock: Clock
  readonly log: Logger
  /**
   * True while the session has work in flight (a turn executing, or background subagents/shells running).
   * A boundary compaction is deferred then: compacting mid-work truncates the work. Optional so
   * tests/probes can omit it; when omitted nothing is deferred.
   */
  readonly isBusy?: (sessionID: string) => Promise<boolean>
}

type BoundaryCompactMiss = "disabled" | "in-flight" | "cooldown" | "too-small" | "read-failed" | "busy" | "compact-failed"
/** Outcome of a boundary-compaction request. `requested: false` carries why nothing was asked of the host. */
export type BoundaryCompactResult = { readonly requested: true; readonly estimatedTokens?: number } | { readonly requested: false; readonly reason: BoundaryCompactMiss }

/** Tuning for the boundary gate. The caller asks only for a cooldown override. */
interface CompactGateArgs {
  /** `force` skips the cooldown — never the busy or in-flight gate. */
  readonly force: boolean
  /** Minimum estimated tokens below which the gate skips. */
  readonly minTokens: number
  readonly logPrefix: string
  readonly logTooSmall: boolean
}
type CompactGateResult = { readonly ok: true; readonly size: number | undefined } | { readonly ok: false; readonly reason: BoundaryCompactMiss }

/** An in-flight entry older than this is considered lost and swept. */
const INFLIGHT_STALE_MS = 10 * 60_000

export class AutoCompactor {
  private readonly inFlight = new Map<string, number>()
  private readonly requestedAt = new Map<string, number>()

  constructor(private readonly deps: CompactorDeps) {}

  /** Fail closed: if the busy check itself errors, assume work is in flight and defer the compaction. */
  private async isBusy(sessionID: string): Promise<boolean> {
    if (!this.deps.isBusy) return false
    try {
      return await this.deps.isBusy(sessionID)
    } catch (error) {
      this.deps.log.warn("compact: busy check failed; deferring compaction", { sessionID, error: String(error) })
      return true
    }
  }

  /** Sweep stale in-flight entries; a compaction that never reported back is presumed lost. */
  private sweepStale(): void {
    const now = this.deps.clock.now()
    for (const [id, at] of this.inFlight) if (now - at >= INFLIGHT_STALE_MS) this.inFlight.delete(id)
  }

  /**
   * The boundary gate: sweep, busy, in-flight, cooldown, context read, size check, then the post-read
   * busy/in-flight re-check and stamp. Returns the reason for any skip, or the estimated size on success
   * (undefined when the window holds no usable usage row). The stamp is taken after every guard, so a
   * slow context read cannot backdate it.
   */
  private async passGate(sessionID: string, args: CompactGateArgs): Promise<CompactGateResult> {
    const { context, clock, log } = this.deps
    this.sweepStale()
    if (await this.isBusy(sessionID)) {
      log.info(`${args.logPrefix} deferred: session has work in flight`, { sessionID })
      return { ok: false, reason: "busy" }
    }
    // Sample the cooldown clock after the busy probe so a slow probe cannot defer a legitimate request.
    const now = clock.now()
    if (this.inFlight.has(sessionID)) return { ok: false, reason: "in-flight" }
    if (!args.force && now - (this.requestedAt.get(sessionID) ?? 0) < COMPACT_COOLDOWN_MS) return { ok: false, reason: "cooldown" }

    let messages: readonly unknown[]
    try {
      messages = await context(sessionID)
    } catch (error) {
      log.warn(`${args.logPrefix}: could not read the session context`, { sessionID, error: String(error) })
      return { ok: false, reason: "read-failed" }
    }
    const size = estimateContextTokens(messages)
    if (size !== undefined && size < args.minTokens) {
      if (args.logTooSmall) log.info(`${args.logPrefix} skipped: context is small`, { sessionID, size })
      return { ok: false, reason: "too-small" }
    }
    // The context read can take seconds; re-check both gates before firing so work that started during
    // the fetch is never compacted mid-work.
    if (await this.isBusy(sessionID)) {
      log.info(`${args.logPrefix} deferred: session has work in flight`, { sessionID })
      return { ok: false, reason: "busy" }
    }
    if (this.inFlight.has(sessionID)) return { ok: false, reason: "in-flight" }
    const stampedAt = clock.now()
    this.requestedAt.set(sessionID, stampedAt)
    this.inFlight.set(sessionID, stampedAt)
    return { ok: true, size }
  }

  /**
   * Compacts at a loop-iteration boundary so the next iteration starts from a fresh context.
   * Never requested mid-work: a turn executing or background subagents/shells running defers the compaction.
   * Subject to in-flight and cooldown guards; skips tiny contexts. `force` skips only the cooldown — never the in-flight or busy gate.
   * `cold` is forwarded to the host so the boundary compaction replays as no conversation at all; callers that are
   * not a new goal version must leave it unset.
   */
  async compactAtBoundary(sessionID: string, opts?: { force?: boolean; cold?: boolean }): Promise<BoundaryCompactResult> {
    const { compact, emitter, config, log } = this.deps
    if (!config.compactOnLoopIteration) return { requested: false, reason: "disabled" }
    const gate = await this.passGate(sessionID, {
      force: opts?.force ?? false,
      minTokens: BOUNDARY_MIN_TOKENS,
      logPrefix: "boundary compact",
      logTooSmall: true,
    })
    if (!gate.ok) return { requested: false, reason: gate.reason }
    const size = gate.size
    try {
      // `cold` is forwarded only when the caller is a goal-loop version boundary. The mark is set inside this call,
      // after every busy/in-flight/cooldown guard has passed, so a deferred or skipped request never leaves the
      // session primed for a cold replay on an unrelated later compaction.
      await compact(sessionID, { cold: opts?.cold })
    } catch (error) {
      this.inFlight.delete(sessionID)
      const message = truncate(errorMessage(error), 160)
      log.warn("boundary compact failed to start", { sessionID, error: message })
      emitter.notice({ sessionID, kind: "compact", level: "warning", title: "Auto-compact failed to start", message })
      return { requested: false, reason: "compact-failed" }
    }
    emitter.notice({
      sessionID,
      kind: "compact",
      level: "info",
      title: "Auto-compact requested (loop boundary)",
      message: size !== undefined ? `~${size} tokens estimated at the loop boundary` : "context size unknown; compacting at the loop boundary",
    })
    return size !== undefined ? { requested: true, estimatedTokens: size } : { requested: true }
  }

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
    this.requestedAt.delete(sessionID)
  }
}

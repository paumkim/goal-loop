/**
 * Plugin-managed auto-compaction. When the estimated model-visible context of a session is at or above a
 * configurable absolute token threshold, the plugin itself asks the host to compact the session. This is a
 * window-independent complement to opencode's window-relative `compaction.buffer`.
 *
 * All guards are timestamp-based; the compactor keeps no timers alive.
 */
import { BOUNDARY_MIN_TOKENS, COMPACT_COOLDOWN_MS } from "../core/constants.ts"
import { estimateContextTokens, estimateContextTokensWithFallback } from "../core/context-size.ts"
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
   * Every plugin-initiated compaction is deferred then: compacting mid-work truncates the work.
   * Optional so tests/probes can omit it; when omitted nothing is deferred.
   */
  readonly isBusy?: (sessionID: string) => Promise<boolean>
}

type BoundaryCompactMiss = "disabled" | "in-flight" | "cooldown" | "too-small" | "read-failed" | "busy" | "compact-failed"
/** Outcome of a boundary-compaction request. `requested: false` carries why nothing was asked of the host. */
export type BoundaryCompactResult = { readonly requested: true; readonly estimatedTokens?: number } | { readonly requested: false; readonly reason: BoundaryCompactMiss }

/** Per-entry-point tuning for the shared gate; the two callers differ only in these knobs. */
interface CompactGateArgs {
  /** Entry-point feature flag (threshold disabled vs loop-boundary flag disabled). */
  readonly disabled: boolean
  /** Boundary requests may force past the cooldown; maybeCompact never may. */
  readonly force: boolean
  /** Minimum estimated tokens below which the gate skips. */
  readonly minTokens: number
  /** The threshold path uses the byte fallback when usage is absent; the boundary path stays exact. */
  readonly useFallback: boolean
  /** maybeCompact skips unknown-size contexts; boundary compaction proceeds with unknown size. */
  readonly skipUnknownSize: boolean
  /** Log prefix so the shared messages match the calling entry point. */
  readonly logPrefix: string
  /** Only boundary compaction logs the small-context skip. */
  readonly logTooSmall: boolean
  /** Boundary compaction judges the cooldown after the async busy probe; the threshold path judges it before. */
  readonly cooldownAfterBusy: boolean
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
   * The one gate shared by both compaction entry points: sweep, busy, in-flight, cooldown, context read,
   * size check, then the post-read busy/in-flight re-check and stamp. Returns the reason for any skip, or the
   * estimated size on success. The stamp is taken after every guard, so a slow context read cannot backdate it.
   */
  private async passGate(sessionID: string, args: CompactGateArgs): Promise<CompactGateResult> {
    const { context, clock, log } = this.deps
    if (args.disabled) return { ok: false, reason: "disabled" }
    let now = clock.now()
    this.sweepStale()
    if (await this.isBusy(sessionID)) {
      log.info(`${args.logPrefix} deferred: session has work in flight`, { sessionID })
      return { ok: false, reason: "busy" }
    }
    // The busy check awaits host work. The boundary entry point used to sample the cooldown clock after
    // it; keep that here so a slow probe cannot defer a legitimate request by another iteration.
    if (args.cooldownAfterBusy) now = clock.now()
    if (this.inFlight.has(sessionID)) return { ok: false, reason: "in-flight" }
    if (!args.force && now - (this.requestedAt.get(sessionID) ?? 0) < COMPACT_COOLDOWN_MS) return { ok: false, reason: "cooldown" }

    let messages: readonly unknown[]
    try {
      messages = await context(sessionID)
    } catch (error) {
      log.warn(`${args.logPrefix}: could not read the session context`, { sessionID, error: String(error) })
      return { ok: false, reason: "read-failed" }
    }
    const size = args.useFallback ? estimateContextTokensWithFallback(messages) : estimateContextTokens(messages)
    if (size === undefined && args.skipUnknownSize) {
      log.info(`${args.logPrefix}: context size unknown; skipping`, { sessionID })
      return { ok: false, reason: "too-small" }
    }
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

  /** Compact the session when the estimated context is at or above `config.compactAtTokens`. A missing usage row falls back to a bounded byte estimate. */
  async maybeCompact(sessionID: string): Promise<void> {
    const { compact, emitter, config, log } = this.deps
    const gate = await this.passGate(sessionID, {
      disabled: config.compactAtTokens <= 0,
      force: false,
      minTokens: config.compactAtTokens,
      useFallback: true,
      skipUnknownSize: true,
      logPrefix: "auto-compact",
      logTooSmall: false,
      cooldownAfterBusy: false,
    })
    if (!gate.ok) return
    const size = gate.size
    try {
      await compact(sessionID)
    } catch (error) {
      // Keep requestedAt for the cooldown; clear in-flight so a retry is possible later.
      this.inFlight.delete(sessionID)
      const message = truncate(errorMessage(error), 160)
      log.warn("auto-compact: compaction failed to start", { sessionID, error: message })
      emitter.notice({
        sessionID,
        kind: "compact",
        level: "warning",
        title: "Auto-compact failed to start",
        message,
      })
      return
    }
    emitter.notice({
      sessionID,
      kind: "compact",
      level: "info",
      title: "Auto-compact requested",
      message: `~${size} tokens estimated (threshold ${config.compactAtTokens})`,
    })
  }

  /**
   * Compacts at a loop-iteration boundary regardless of the token threshold, so the next iteration starts from a fresh context.
   * Never requested mid-work: a turn executing or background subagents/shells running defers the compaction.
   * Subject to in-flight and cooldown guards; skips tiny contexts. `force` skips only the cooldown — never the in-flight or busy gate.
   * `cold` is forwarded to the host so the boundary compaction replays as no conversation at all; callers that are
   * not a new goal version must leave it unset.
   */
  async compactAtBoundary(sessionID: string, opts?: { force?: boolean; cold?: boolean }): Promise<BoundaryCompactResult> {
    const { compact, emitter, config, log } = this.deps
    // Feature flag stays at this entry point: the loop gate asks a different question from the token threshold.
    if (!config.compactOnLoopIteration) return { requested: false, reason: "disabled" }
    const gate = await this.passGate(sessionID, {
      disabled: false,
      force: opts?.force ?? false,
      minTokens: BOUNDARY_MIN_TOKENS,
      useFallback: false,
      skipUnknownSize: false,
      logPrefix: "boundary compact",
      logTooSmall: true,
      cooldownAfterBusy: true,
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

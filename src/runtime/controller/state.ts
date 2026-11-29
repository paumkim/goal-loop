import type { GoalConfig } from "../../core/config.ts"
import {
  type CommitPolicy,
  type UsageSnapshot,
} from "../../core/types.ts"
import { resolveVerifyChecks } from "../../core/verify-matrix.ts"
import type { BackgroundPort, Clock, EmitterPort, EvaluatorPort, Logger, SessionPort, VerifierPort } from "../ports.ts"
import type { BoundaryCompactResult } from "../compactor.ts"
import type { GoalStore } from "../store.ts"

export type ResolvedVerifyCheckDef = ReturnType<typeof resolveVerifyChecks>["checks"][number]
/** One resolved check plus its applicability decisions, shared by verifyMet and its helpers. */
export interface ApplicableVerifyCheck {
  def: ResolvedVerifyCheckDef
  requiredNow: boolean
  inScope: boolean
}
export interface ControllerDeps {
  readonly config: GoalConfig
  readonly directory: string
  /** The commit rule that applies to this session's directory. */
  readonly commit: CommitPolicy
  /**
   * Recomputes the commit rule for a directory a session has moved into. Optional so existing callers (tests,
   * probes) keep the fixed `commit`; the host wires it from `resolveCommitPolicy` so a session that leaves one
   * repository for another gets the new repository's rule in its prompts.
   */
  readonly commitFor?: (directory: string) => CommitPolicy
  readonly session: SessionPort
  readonly evaluator: EvaluatorPort
  readonly background: BackgroundPort
  readonly store: GoalStore
  readonly emitter: EmitterPort
  /** Optional harness-side verifier for `evaluator.verifyCommand`. Required only when the command is configured; a `met` verdict is downgraded to `not_met` without one (fail closed). */
  readonly verifier?: VerifierPort
  /**
   * Asks the host to compact the session at a loop-iteration boundary so the next iteration arms with a fresh
   * context. Optional so tests/probes can omit it; awaiting only waits for the host's acceptance of the request.
   * `force` skips the cooldown (never the in-flight/busy gate): used to re-request a compaction that never landed.
   * `cold` makes that compaction replay as no conversation — this is a new goal version, so the worker starts from
   * the freshly armed condition rather than the previous version's transcript.
   */
  readonly compactAtBoundary?: (sessionID: string, opts?: { force?: boolean; cold?: boolean }) => Promise<BoundaryCompactResult>
  /** Estimated model-visible context size in tokens, or undefined when unknown. Used to detect a landed boundary compaction. */
  readonly estimateContext?: (sessionID: string) => Promise<number | undefined>
  /** The selected model's usable context window in tokens (OpenCode v2's `inputWindow(model.limit)`), or undefined when unknown. Feeds the HUD context meter. */
  readonly contextLimit?: (sessionID: string) => Promise<number | undefined>
  /** Session context/messages for scoped transcript/artifact evidence checks (best-effort). */
  readonly context?: (sessionID: string) => Promise<readonly unknown[]>
  readonly clock: Clock
  readonly log: Logger
  readonly newId?: () => string
}

/** Volatile per-session state that never needs persisting. */
export interface Runtime {
  /** Owning session — lets invalidate() emit the evaluating:false flip it causes (the in-flight evaluate() would otherwise return silently into the 30s stale window). */
  readonly sessionID: string
  /** Bumped by anything that invalidates in-flight async work (new turn, prompt, clear, replace). */
  epoch: number
  toolCalls: number
  /** Tool calls accumulated across the whole current loop iteration (resets when the iteration is armed). */
  iterationToolCalls: number
  /** Tool calls from turns whose evaluation was deferred by background work. */
  carriedToolCalls: number
  evaluating: boolean
  /** Token of the innermost scope currently owning `evaluating`. A scope releases the flag only if it still owns it, so a throw on any exit path cannot wedge the session. */
  evaluatingOwner?: object
  /** Set when a synthetic steer was dispatched (continuation, retry, check-in, loop arm): the next execution's succeeded event evaluates; any succeeded delivered before the next started is a straggler and is ignored. */
  awaitingExecution: boolean
  /** Tool-call count at the last continuation dispatch. New tools after it prove the continuation's own turn ran even if its execution.started was lost. */
  continuationTools?: number
  /** Ignore a duplicated succeeded event from the execution that just ended until a new execution starts. */
  dropStragglerSucceeded: boolean
  /** Set when this iteration deferred an evaluation because background work was running: background work is real work for the zero-tool not-progress guard. */
  iterationDeferred: boolean
  /** True while the arm-time planner is distilling a fresh /goal. No new record exists yet, so a leftover wake timer must not fire into the parent while planning runs. */
  planning?: boolean
  abort?: AbortController
  timer?: unknown
  /**
   * Retry timer for a superseded loop-advance step. Unlike the turn timer, an injected child-completion wake
   * must not erase it: losing it strands a met verdict with `verdict` still on the record and the loop `active`.
   */
  loopRecovery?: { timer: unknown; epoch: number }
  deferredSince?: number
  /** True while the main session is heartbeating (an execution started or a tool was called): the pill paints
   *  `active`, not `waiting`, while the agent is actually working — even when a background deferral is pending. */
  heartbeating?: boolean
  /** Last `waiting` value pushed to the TUI; the heartbeat sync emits only when the computed paint actually flips. */
  waitingPaint?: boolean
  lastCheckinAt?: number
  /** Backoff counter for retrying a failed loop-planner step. */
  loopRetries?: number
  /** Successful loop-summary generation for one iteration, replayed when a later step retries the whole
   *  advance. Keyed by iteration so a new iteration recomputes it; only successes are cached, so a failed
   *  summarizer is retried instead of replayed as an error string. */
  loopSummaryCache?: { iteration: number; summary: string }
  /** Backoff counter for retrying a failed busy/background-state check. */
  busyRetries?: number
  /** Short re-read budget after a judge gate abstained for missing/late evidence. Bounded so a reportless turn cannot retry forever. */
  abstentionRetries?: number
  /** One-shot notice flags for caps an armed loop runs past without pausing (never re-fired; anti-stacking). */
  capNotified?: boolean
  stallNotified?: boolean
  /** One-shot: the "paused at turn cap" courtesy warning already fired for this freeze. */
  capFreezeNotified?: boolean
  /** Cumulative usage snapshot captured when the current loop iteration was armed (arm / advance). Runtime-local like iterationToolCalls; a restored runtime drops it, so the next recorded iteration carries no spend — never estimated. */
  armUsage?: UsageSnapshot
  /** Cumulative usage reading from the previous evaluation turn (arm-time reading seeds it). Runtime-local like armUsage; a restored runtime drops it, so the first recorded verdict after a restore carries no turn spend — never estimated. */
  turnUsage?: UsageSnapshot
  /** Last host-measured figures, computed at evaluation time: spend vs the record baseline and the estimated prompt-context size. Carried by every `changed` snapshot this session emits until recomputed (compaction landing drops or replaces the context half — it describes a context the host just replaced). Runtime-local like armUsage; a restored runtime drops it. */
  figures?: { readonly spend?: UsageSnapshot; readonly contextSize?: number; readonly contextLimit?: number }
  /** Reuse cache for identical fresh verification-command results within the same evaluated turn/HEAD. */
  verifyCache?: { head?: string; turn: number; results: Map<string, import("../../core/types.ts").VerifyCheckEvidence> }
}

/** Token sets of a normalized string, deduplicated; input must already be normalized (lowercase, one space per separator run). */
export const tokensOf = (normalized: string): Set<string> => new Set(normalized.split(" ").filter(Boolean))

export type InterruptReason = "user" | "shutdown" | "superseded" | "inactivity" | (string & {})

// Re-exports keep the historical grouping available to internal consumers; each declaration
// has exactly one owner (loop.ts / compaction.ts), so nothing is duplicated here.
export { COMPACT_MISS_NOTICE, REANCHOR_MIN_INTERVAL_MS, SUMMARY_CHARS_PER_TOKEN } from "./compaction.ts"
export {
  backoffMs, clampedVerifyConcurrency, CONTINUE_RETRY_MS, MAX_CHECKIN_BACKOFF_FACTOR,
  PAUSE_RETRY_MS, RETRY_BASE_MS, RETRY_MAX_MS, REEVALUATE_BASE_MS,
} from "./loop.ts"

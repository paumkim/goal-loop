import type { GoalConfig } from "../../core/foundation/config.ts"
import {
  type CommitPolicy,
  type UsageSnapshot,
} from "../../core/foundation/types.ts"
import { resolveVerifyChecks } from "../../core/evidence/verify-matrix.ts"
import type { BackgroundPort, Clock, EmitterPort, EvaluatorPort, Logger, SessionPort, VerifierPort } from "../ports.ts"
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
  /** The selected model's usable context window in tokens (OpenCode v2's `inputWindow(model.limit)`), or undefined when unknown. Feeds the HUD context meter. */
  readonly contextLimit?: (sessionID: string) => Promise<number | undefined>
  /** Estimated model-visible tokens for the HUD context meter (best-effort). */
  readonly estimateContext?: (sessionID: string) => Promise<number | undefined>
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
  /** Tool calls from turns whose evaluation was deferred by background work. */
  carriedToolCalls: number
  evaluating: boolean
  /** Token of the innermost scope currently owning `evaluating`. A scope releases the flag only if it still owns it, so a throw on any exit path cannot wedge the session. */
  evaluatingOwner?: object
  /** Set when a synthetic steer was dispatched (continuation, retry, check-in): the next execution's succeeded event evaluates; any succeeded delivered before the next started is a straggler and is ignored. */
  awaitingExecution: boolean
  /** Tool-call count at the last continuation dispatch. New tools after it prove the continuation's own turn ran even if its execution.started was lost. */
  continuationTools?: number
  /** Ignore a duplicated succeeded event from the execution that just ended until a new execution starts. */
  dropStragglerSucceeded: boolean
  /** True while the arm-time planner is distilling a fresh /goal. No new record exists yet, so a leftover wake timer must not fire into the parent while planning runs. */
  planning?: boolean
  abort?: AbortController
  timer?: unknown
  /**
   * Retry timer for a re-land whose verdict was superseded by a wake. Unlike the turn timer, an injected
   * wake must not erase it: losing it strands a computed verdict with nothing dispatched.
   */
  verdictRecovery?: { timer: unknown; epoch: number }
  deferredSince?: number
  /** True while the main session is heartbeating (an execution started or a tool was called): the pill paints
   *  `active`, not `waiting`, while the agent is actually working — even when a background deferral is pending. */
  heartbeating?: boolean
  /** Last `waiting` value pushed to the TUI; the heartbeat sync emits only when the computed paint actually flips. */
  waitingPaint?: boolean
  lastCheckinAt?: number
  /** Backoff counter for retrying a failed busy/background-state check. */
  busyRetries?: number
  /** Short re-read budget after a judge gate abstained for missing/late evidence. Bounded so a reportless turn cannot retry forever. */
  abstentionRetries?: number
  /** One-shot: the "paused at turn cap" courtesy warning already fired for this freeze. */
  capFreezeNotified?: boolean
  /** Cumulative usage reading from the previous evaluation turn (arm-time reading seeds it). Runtime-local; a restored runtime drops it, so the first recorded verdict after a restore carries no turn spend — never estimated. */
  turnUsage?: UsageSnapshot
  /** Last host-measured figures, computed at evaluation time: spend vs the record baseline and the estimated prompt-context size. Carried by every `changed` snapshot this session emits until recomputed (compaction landing drops or replaces the context half — it describes a context the host just replaced). Runtime-local; a restored runtime drops it. */
  figures?: { readonly spend?: UsageSnapshot; readonly contextSize?: number; readonly contextLimit?: number }
  /** Reuse cache for identical fresh verification-command results within the same evaluated turn/HEAD. */
  verifyCache?: { head?: string; turn: number; results: Map<string, import("../../core/foundation/types.ts").VerifyCheckEvidence> }
}

export type InterruptReason = "user" | "shutdown" | "superseded" | "inactivity" | (string & {})


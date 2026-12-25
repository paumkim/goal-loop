/** Lifecycle of a goal. `active` and `paused` are live; the rest are terminal. */
export type GoalStatus = "active" | "paused" | "achieved" | "impossible" | "cleared" | "failed"

export type Verdict = "met" | "not_met" | "impossible"

/** What the user asked for: finished work has to be committed before the goal counts as met. */
export interface CommitRequest {
  /** The user wants the commit rule. */
  readonly enabled: boolean
  /** Branch the finished work has to land on. */
  readonly branch: string
  /**
   * Coordinator mode: when `"auto"` (default) detect coordinator repositories from the working tree
   * (`.goal-loop/coordinator/config.json` + `state.json`, or the coordinator bin plus one of them)
   * and switch normal agents to `wt/<slug>` + submit. When `true` force coordinator mode, when `false`
   * disable it. See `resolveCommitPolicy` and `detectCoordinator`.
   */
  readonly coordinator?: "auto" | boolean
}

/**
 * The commit rule as it applies to one session, after the repository was inspected: one
 * resolved state, never a combination of independent flags.
 *
 * `direct` and `unborn` commit on `branch` directly (`unborn` is a repository with no commit
 * yet, where a coordinator lease has no base). `coordinator` routes through `wt/<slug>` +
 * submit. The `unknown-head-*` states keep the rule off because the checked-out branch could
 * not be proved; they still carry the coordinator data a prompt or status line may show.
 */
export type CommitPolicy =
  | { readonly state: "disabled"; readonly branch: string; readonly reason: string }
  | { readonly state: "outside-repository"; readonly branch: string; readonly reason: string }
  | { readonly state: "unborn"; readonly branch: string; readonly reason: string }
  | { readonly state: "direct"; readonly branch: string; readonly reason: string }
  | {
      readonly state: "coordinator"
      /** Branch the finished work has to land on (the merge target). */
      readonly branch: string
      readonly reason: string
      /** Absolute path to the coordinator wrapper; omitted when no binary can be located (never repo-relative). */
      readonly coordinatorBin?: string
      /** Worktree directory, e.g. `worktree`. */
      readonly worktreeDir: string
    }
  | { readonly state: "unknown-head-direct"; readonly branch: string; readonly reason: string }
  | {
      readonly state: "unknown-head-coordinator"
      readonly branch: string
      readonly reason: string
      readonly coordinatorBin?: string
      readonly worktreeDir: string
    }

/** Whether the commit rule is on: finished work must be committed before the goal counts as met. */
export const commitRequired = (policy: CommitPolicy): boolean =>
  policy.state === "direct" || policy.state === "unborn" || policy.state === "coordinator"

/** Live (resumable) statuses. `failed` and `cleared` are both terminal but distinct: `failed` means an unrecoverable error ended the goal, `cleared` means the user ended it. Neither is resumable. */
const LIVE_STATUSES: ReadonlySet<GoalStatus> = new Set(["active", "paused"])

export const isLive = (status: GoalStatus) => LIVE_STATUSES.has(status)

export interface UsageSnapshot {
  readonly cost: number
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

export const EMPTY_USAGE: UsageSnapshot = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

export type VerifyCheckType = "typecheck" | "tests" | "lint" | "build" | "smoke" | "custom" | "goal-declared"
/** Runtime counterpart of {@link VerifyCheckType}: the one set of accepted verify-check types. */
export const VERIFY_CHECK_TYPES: ReadonlySet<string> = new Set([
  "typecheck", "tests", "lint", "build", "smoke", "custom", "goal-declared",
])

export type VerifyEvidenceMode = "command" | "artifact" | "either"
export type VerifyCheckSource = "configured" | "legacy" | "goal-declared"
type VerifyCheckRunState = "executed" | "artifact" | "reused" | "skipped"

/** Runtime counterparts of the verify unions above. One home, consumed by config, verify-matrix and wire. */
export const VERIFY_EVIDENCE_MODES: ReadonlySet<string> = new Set(["command", "artifact", "either"])
export const VERIFY_CHECK_SOURCES: ReadonlySet<string> = new Set(["configured", "legacy", "goal-declared"])
export const VERIFY_RUN_STATES: ReadonlySet<string> = new Set(["executed", "artifact", "reused", "skipped"])

/** Evidence captured for one verification-matrix check (additive, persisted in verdict trail). */
export interface VerifyCheckEvidence {
  readonly id: string
  readonly type: VerifyCheckType
  readonly label?: string
  readonly command: string
  /** Where this check came from (additive). */
  readonly source?: VerifyCheckSource
  /** Declared/allowed evidence mode (additive, default command for legacy). */
  readonly evidenceMode?: VerifyEvidenceMode
  /** How this result was satisfied/produced for this evaluation (additive). */
  readonly runState?: VerifyCheckRunState
  readonly required: boolean
  /** True when this check/evidence was scoped for the evaluated goal/profile. */
  readonly scoped: boolean
  /** Deterministic scope/coverage decision summary (additive). */
  readonly scopeDecision?: string
  readonly pass: boolean
  /** Exit code; null when no command exit applies. */
  readonly code: number | null
  readonly timedOut?: boolean
  /** Last lines of command output or artifact evidence excerpt, display-safe, capped. */
  readonly tail?: string
  /** Concrete reason when missing/unscoped/failed/skipped. */
  readonly reason?: string
  /** Concrete next action when unmet (additive). */
  readonly nextAction?: string
  /** Wall-clock duration in ms for this check execution/evaluation (additive). */
  readonly durationMs?: number
  /** True when this result reused an identical fresh check result from the same evaluated turn/HEAD (additive). */
  readonly reused?: boolean
  /** Reuse source key/label when reused (additive). */
  readonly reusedFrom?: string
  /** True when executed concurrently with other checks in this matrix run (additive). */
  readonly parallel?: boolean
  /** Concurrency slot/index metadata (additive). */
  readonly concurrency?: number
  /** True when skipped by configured semantics/short-circuit (additive). */
  readonly skipped?: boolean
  /** Required artifact patterns declared for artifact/either evidence checks (additive). */
  readonly artifactPatterns?: readonly string[]
  /** Artifact patterns matched as fresh scoped transcript/artifact evidence (additive). */
  readonly artifactMatched?: readonly string[]
  /** Artifact patterns still missing for artifact evidence satisfaction (additive). */
  readonly artifactMissing?: readonly string[]
  /** Explicit execution/evidence mode label for reporting (additive). */
  readonly executionMode?: "command" | "artifact" | "reused-command" | "reused-artifact" | "skipped"
}

/** Profile-aware matrix evidence recorded for a candidate met verdict (legacy single verifyCommand is represented as one check). */
export interface VerdictVerificationMatrix {
  /** Resolved profile label (e.g. default, broad, custom). */
  readonly profile: string
  readonly broadGoal: boolean
  readonly pass: boolean
  readonly checks: readonly VerifyCheckEvidence[]
  /** Required check ids/types that were missing, unscoped, or not satisfied. */
  readonly missing: readonly string[]
  /** Deterministic scope/coverage policy reasons (additive). */
  readonly coverageReasons?: readonly string[]
  /** Timing/concurrency summary (additive). */
  readonly timing?: {
    readonly totalMs: number
    readonly concurrency: number
    readonly parallel: boolean
    readonly reused: number
    readonly executed: number
    readonly skipped: number
  }
  /** Parsed/flagged malformed goal-declared directives (additive; never executed). */
  readonly malformedGoalChecks?: readonly { readonly raw: string; readonly reason: string }[]
}

export interface VerdictEntry {
  readonly turn: number
  readonly verdict: Verdict
  readonly reason: string
  readonly at: number
  /** Tool calls the evaluating turn used (0 = the turn produced nothing — at a met verdict that means the condition already held at HEAD). Absent on records written before this field landed; never fabricated. */
  readonly toolCalls?: number
  /** Marginal usage this turn consumed (delta against the previous turn's measurement; the first turn diffs against the arm-time reading). Absent on records written before this field landed or when the host cannot measure — never estimated. */
  readonly spend?: UsageSnapshot
  /** The sha HEAD resolved to when this turn was evaluated. Absent outside a repository or when HEAD could not be read — never guessed. */
  readonly sha?: string
  /**
   * Verification gate evidence when the verification command ran for this evaluated turn (pass, or a met verdict downgraded to not_met by the gate).
   * Additive; absent when no gate ran for the turn. Records explicit pass/fail evidence in the verdict trail.
   */
  readonly verify?: {
    readonly command: string
    readonly code: number | null
    readonly timedOut?: boolean
    readonly tail?: string
  }
  /** Profile-aware verification matrix evidence for this turn (additive; preferred over legacy single `verify` when present). */
  readonly verification?: VerdictVerificationMatrix
}

/**
 * Evaluated-turn records (the verdict trail) retained on `history`. The splice was always there
 * (oldest dropped past 20) but silent: no counter, so no display could say how much of the trail
 * is gone. Lives here so every producer and consumer agrees on the bound. Sized so the trail
 * stays useful on screen while the record stays small; a fresh goal needs a few turns before the cap matters.
 */
export const MAX_VERDICT_HISTORY_ENTRIES = 20

/** Total evaluated turns a consumer should count: the retained entries plus the ones the cap dropped. */
export const totalVerdictCount = (goal: { readonly history?: readonly VerdictEntry[]; readonly historyDropped?: number }): number =>
  (goal.historyDropped ?? 0) + (goal.history?.length ?? 0)

/**
 * Bounds a verdict trail to the newest `MAX_VERDICT_HISTORY_ENTRIES` entries. Returns the retained slice
 * and how many were dropped this call (0 at or below the cap). Callers add the drop count onto the
 * record's `historyDropped` so displays can say "N most recent of M evaluated turns" honestly.
 */
export const boundVerdictHistory = (entries: readonly VerdictEntry[]): { retained: VerdictEntry[]; dropped: number } =>
  entries.length <= MAX_VERDICT_HISTORY_ENTRIES
    ? { retained: [...entries], dropped: 0 }
    : { retained: entries.slice(-MAX_VERDICT_HISTORY_ENTRIES), dropped: entries.length - MAX_VERDICT_HISTORY_ENTRIES }

/**
 * Terminal goal records kept at plugin storage per directory. A goal that finished (achieved/impossible/cleared/failed)
 * leaves its record behind for `spend`/`peekSnapshot` to answer about; an unbounded backlog of those is dead weight.
 * Live records (active/paused) are never pruned. See `selectTerminalRecordsToPrune`.
 */
export const MAX_TERMINAL_RECORD_ENTRIES = 50

/** Terminal records whose last-activity stamp (`endedAt`, falling back to `startedAt`) is older than this are pruned. */
export const TERMINAL_RECORD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

interface TerminalPruneSelection {
  /** sessionIDs of the records to remove. */
  readonly pruned: string[]
  /** How many were pruned by the age cap. */
  readonly droppedAged: number
  /** How many were pruned by the count cap (the newest `MAX_TERMINAL_RECORD_ENTRIES` are kept). */
  readonly droppedBeyondCap: number
  /** How many terminal records were offered to the selector (live records are ignored). */
  readonly offered: number
  /** Terminal records kept because they carry no usable stamp (no `endedAt`/`startedAt`): age can never be judged. */
  readonly unstampedKept: number
}

/**
 * Chooses which terminal records to prune: any terminal record past `TERMINAL_RECORD_MAX_AGE_MS` (by `endedAt`,
 * falling back to `startedAt`), then — from the survivors — all but the newest `MAX_TERMINAL_RECORD_ENTRIES` by the
 * same stamp. Live records are ignored entirely. Terminal records with no usable stamp are kept (their age can never
 * be judged) and are reported via `unstampedKept`, never silently counted as fresh or as pruned.
 */
export const selectTerminalRecordsToPrune = (
  records: readonly GoalRecord[],
  nowMs: number,
): TerminalPruneSelection => {
  const terminal = records.filter((r) => !isLive(r.status))
  const stamped: Array<{ sessionID: string; at: number }> = []
  let unstampedKept = 0
  for (const r of terminal) {
    const at = typeof r.endedAt === "number" && Number.isFinite(r.endedAt) ? r.endedAt
      : typeof r.startedAt === "number" && Number.isFinite(r.startedAt) ? r.startedAt
      : undefined
    if (at === undefined) unstampedKept++
    else stamped.push({ sessionID: r.sessionID, at })
  }
  const fresh = stamped.filter((x) => nowMs - x.at <= TERMINAL_RECORD_MAX_AGE_MS)
  const droppedAged = stamped.length - fresh.length
  const newestFirst = [...fresh].sort((a, b) => b.at - a.at)
  const beyond = newestFirst.slice(MAX_TERMINAL_RECORD_ENTRIES)
  return {
    pruned: [...stamped.filter((x) => nowMs - x.at > TERMINAL_RECORD_MAX_AGE_MS).map((x) => x.sessionID), ...beyond.map((x) => x.sessionID)],
    droppedAged,
    droppedBeyondCap: beyond.length,
    offered: terminal.length,
    unstampedKept,
  }
}

/** Why the goal paused. Machine-readable so a surface can render the exact remedy instead of a generic hint; absent on records persisted before this field existed (restore falls back to the generic line). */
export type PauseCause = "cap" | "stall" | "user" | "repeated_failure" | "usage_limit"

/** Persisted goal state. Plain JSON so it round-trips through plugin storage. */
export interface GoalRecord {
  readonly version: 1
  readonly id: string
  readonly sessionID: string
  /** Mutable: a session that moves directories updates its goal's location (see `noteSessionDirectory`). */
  directory: string
  /** Mutable: re-arming the same record can replace the condition. */
  condition: string
  status: GoalStatus
  /** Latest reason, pause cause, or end reason. */
  reason?: string
  verdict?: Verdict
  readonly setAt: number
  /** Timer origin — the arm stamp of the first arm. Stable across re-arms and restores; the TUI pill's elapsed timer tracks from here to terminal state. */
  startedAt: number
  endedAt?: number
  /** Evaluated turns. */
  turns: number
  /** Consecutive evaluated turns without tool use. */
  stall: number
  /** Why the goal is paused; set when entering the paused status, cleared on resume/finish. Absent outside paused records and on pre-pauseCause persisted records. */
  pauseCause?: PauseCause
  /** The classifier's short label for the unrecoverable error that failed the goal (e.g. "authentication failure"). Set only on records entering the failed status; absent on legacy records and non-failed goals. */
  failureLabel?: string
  /**
   * The last verification-gate command run against this record (additive; absent on legacy records,
   * on goals with no command configured, and on non-met verdicts — the gate only runs on `met`).
   * Observational only: written by the producer, read by a display surface. The tail is display-safe
   * (control sequences stripped, last lines, capped) and rides the record so a restart restores it.
   */
  lastVerify?: {
    /** The configured command exactly as run. */
    readonly command: string
    /** Exit code; null when the process never returned one (spawn error or timeout). */
    readonly code: number | null
    /** True when the gate killed the command after the verify timeout with no output. */
    readonly timedOut?: boolean
    /** Last lines of combined output, display-safe, capped at the tail. Absent when the command produced no output. */
    readonly tail?: string
    /** ms since epoch (the shared clock). */
    readonly at: number
  }
  /** Latest profile-aware verification matrix run (additive; observational, persisted like lastVerify). */
  lastVerification?: (VerdictVerificationMatrix & { readonly at: number })
  /** Automatic retries since the last successful turn. */
  retries: number
  /** Idle check-ins since the last user prompt. */
  checkins: number
  /** Cumulative usage at arm time, subtracted from later readings for spend. Absent when the arm-time usage read failed: unknown, never a zero placeholder — the first successful read seeds it (see evaluation). */
  baseline?: UsageSnapshot
  final?: UsageSnapshot
  /** Evaluated turns, oldest first. Retained up to `MAX_VERDICT_HISTORY_ENTRIES` (newest kept); see `historyDropped`. */
  history: VerdictEntry[]
  /**
   * How many evaluated-turn records the retention cap dropped from `history` (oldest first).
   * Additive; absent when the cap never engaged. Total evaluated turns = (this ?? 0) + history.length —
   * use `totalVerdictCount`, never `history.length` alone, when a display means "total evaluated".
   */
  historyDropped?: number
  /**
   * Persisted twin of the runtime `deferredSince`: the ms at which the evaluation was deferred because
   * background work (subagents/shells) is in flight. Additive; absent on legacy records and whenever no
   * deferral is in flight. Lets a restart/plugin reload restore the `waiting` pill state the runtime-only
   * flag would otherwise drop mid-wait (observed live: the pill flipped back to `active` after a plugin
   * reload while the background subagent kept running).
   */
  waitingSince?: number
  /**
   * Number of delegated subagents holding evaluation back when the deferral above was armed. Additive;
   * absent on legacy records and whenever no deferral is in flight. Lets the TUI say "waiting for subagent"
   * (and show the count when more than one) instead of a bare "waiting" that hides what the parent is waiting on.
   */
  waitingSubagents?: number
  /**
   * Persisted twin of a turn's in-flight post-turn step, so a restart/plugin reload mid-evaluation resumes
   * the owed step instead of silently dropping it (the goal would otherwise sit active forever: no new
   * `session.execution.succeeded` event arrives after a restart to re-trigger evaluation). Additive; absent
   * on legacy records and whenever no post-turn step is owed. `turn` is the evaluated turn's identity,
   * `tools` the tool count that the volatile runtime would lose, `condition` guards against a re-arm
   * that changed the goal, and `phase` names the step: "evaluate" before the verdict, "continue" after it.
   */
  pendingEvaluation?: {
    readonly turn: number
    readonly tools: number
    readonly condition: string
    readonly phase: "evaluate" | "continue"
    readonly at: number
  }
}

/**
 * One derived lifecycle state for a persisted goal record. `status` alone is not the state:
 * `waiting` and `evaluating` are both `active`, and a terminal record can carry stale live
 * fields. Classifying the combination once keeps every surface from re-deciding which field wins,
 * and `inconsistent` names the contradiction instead of silently picking one.
 */
export type GoalLifecycle =
  | { readonly kind: "active" }
  | { readonly kind: "evaluating"; readonly phase: "evaluate" | "continue"; readonly turn: number }
  | { readonly kind: "waiting"; readonly since: number; readonly subagents: number }
  | { readonly kind: "paused"; readonly cause?: PauseCause }
  | { readonly kind: "achieved" }
  | { readonly kind: "impossible" }
  | { readonly kind: "cleared" }
  | { readonly kind: "failed"; readonly label?: string }
  | { readonly kind: "inconsistent"; readonly declared: GoalStatus; readonly problems: readonly string[] }

/**
 * Classify a record's lifecycle. Legacy records stay valid states: an absent `pauseCause` is
 * still `paused` (restore falls back to the generic line), and absent optional fields change
 * nothing. Only combinations the runtime can never produce are `inconsistent`.
 */
export function goalLifecycle(record: GoalRecord): GoalLifecycle {
  const problems: string[] = []
  const terminal = !isLive(record.status)
  if (terminal && (record.waitingSince !== undefined || record.waitingSubagents !== undefined || record.pendingEvaluation !== undefined))
    problems.push("terminal status carries live evaluation fields")
  if (!terminal && record.endedAt !== undefined) problems.push("endedAt on a non-terminal goal")
  if (record.status === "active" && record.failureLabel !== undefined) problems.push("failureLabel on an active goal")
  if (record.waitingSubagents !== undefined && record.waitingSince === undefined) problems.push("waitingSubagents without waitingSince")
  if (record.pendingEvaluation !== undefined && record.waitingSince !== undefined) problems.push("pendingEvaluation while waiting")
  if (record.status !== "paused" && record.pauseCause !== undefined) problems.push("pauseCause outside a paused goal")
  if (problems.length > 0) return { kind: "inconsistent", declared: record.status, problems }
  switch (record.status) {
    case "active":
      if (record.pendingEvaluation) return { kind: "evaluating", phase: record.pendingEvaluation.phase, turn: record.pendingEvaluation.turn }
      if (record.waitingSince !== undefined) return { kind: "waiting", since: record.waitingSince, subagents: record.waitingSubagents ?? 0 }
      return { kind: "active" }
    case "paused":
      return record.pauseCause === undefined ? { kind: "paused" } : { kind: "paused", cause: record.pauseCause }
    case "achieved":
      return { kind: "achieved" }
    case "impossible":
      return { kind: "impossible" }
    case "cleared":
      return { kind: "cleared" }
    case "failed":
      return record.failureLabel === undefined ? { kind: "failed" } : { kind: "failed", label: record.failureLabel }
  }
}

/** Read model shared with clients over RPC. */
export interface GoalSnapshot extends GoalRecord {
  readonly elapsedMs: number
  /** An evaluation is in flight. */
  readonly evaluating: boolean
  /** Background work is holding evaluation back. */
  readonly waiting: boolean
  /**
   * A synthetic continuation/arm steer was dispatched and the host has not started the execution yet
   * (the arm→execution transition, or a retry/check-in steer in flight). Runtime-truth: always boolean
   * on snapshots built by this server; absent on mirrors/records written by older builds (never guessed).
   * A live goal with `queued: true` is not stuck and not evaluating — the kickoff is in the host's inbox.
   */
  readonly queued?: boolean
  readonly spend?: UsageSnapshot
  /**
   * Estimated prompt tokens, present when the server could compute them (the `get` RPC does; `changed`
   * event snapshots may not, and the TUI carries the last known value forward). Absent = unknown, never 0.
   */
  readonly contextSize?: number
  /**
   * The selected model's usable context window in tokens — OpenCode v2's `inputWindow(model.limit)`:
   * `min(input, context)` when both are reported, else `input ?? context`. This is the capacity the
   * context meter is read against. Absent when the model or its window is unknown — never fabricated.
   */
  readonly contextLimit?: number
}

/**
 * Live work-loop watcher state for one session, served over RPC so the TUI can paint the idle
 * countdown. Presence means armed; `idleSinceMs` is set only while the session is being observed
 * completely idle (the wake fires at `idleSinceMs + WORK_IDLE_MS`), `reportSeen` picks the wake
 * path (fresh `work` reset vs no-reset retry), and `blocker` — when the server knows it — names
 * why the idle clock is not running. `blockedUntilMs` is set while model health or flow/belt resolution parks the wake:
 * the loop stays armed, but no wake can fire before that time, so the stripe never paints a countdown
 * against it. Optional fields are omitted when unset, never present as undefined: the host
 * validates this object against the RPC schema as missing-or-valid, and one explicit undefined
 * fails the whole poll. `armedAtMs` is when the `work` trigger armed the loop; the
 * stripe paints it as the session's work uptime (`up …`), counting in every state — idle or active —
 * for as long as the one arm lives.
 */
export interface WorkLoopSnapshot {
  readonly armed: boolean
  readonly idleSinceMs?: number
  readonly armedAtMs?: number
  readonly reportSeen: boolean
  /** When a parked wake may be retried; set while model health or flow/belt resolution blocks the loop. */
  readonly blockedUntilMs?: number
  readonly blocker?: string
}

export interface ModelRef {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export interface FailureInfo {
  readonly type?: string
  readonly message?: string
  readonly status?: number
  /** Provider machine code, e.g. `insufficient_quota`, `rate_limit_error`, `RESOURCE_EXHAUSTED`. */
  readonly code?: string
  /** Milliseconds the provider asked us to wait (`Retry-After` / `x-ratelimit-reset*`). */
  readonly retryAfterMs?: number
  /** The untouched provider error body, so its own words can be shown verbatim. */
  readonly raw?: unknown
}

export type NoticeLevel = "info" | "success" | "warning" | "error"

export type NoticeKind = "set" | "status" | "cleared" | "achieved" | "impossible" | "paused" | "resumed" | "retry" | "failed" | "checkin" | "error" | "compact" | "loop"

export interface Notice {
  readonly sessionID: string
  readonly kind: NoticeKind
  readonly level: NoticeLevel
  readonly title: string
  readonly message: string
}

/**
 * Validated narrows for data crossing the RPC/TUI boundary. The shared contract (src/rpc.ts) uses plain
 * JSON Schema, so client-side method outputs arrive typed `unknown` and event payloads as untracked records.
 * The guards here check the shape at runtime and hand back the precise type (or drop the payload), which is
 * what the call sites were doing with trust-casts. Pure functions; no I/O. A payload that fails validation
 * is dropped by the caller (the previous entry stays displayed), never partially applied.
 */
import type {
  GoalRecord,
  GoalSnapshot,
  GoalStatus,
  PauseCause,
  Notice,
  NoticeKind,
  NoticeLevel,
  UsageSnapshot,
  Verdict,
  VerdictEntry,
} from "../foundation/types.ts"
import { VERIFY_CHECK_TYPES, VERIFY_EVIDENCE_MODES, VERIFY_CHECK_SOURCES, VERIFY_RUN_STATES } from "../foundation/types.ts"
import { isWindowsHost } from "../foundation/host-platform.ts"
import { isRecord } from "../foundation/record.ts"

/** Normalizes paths for cross-platform equality (case-insensitive drive letters, separators); `platform` is a test seam, defaulting to the running host. */
export const sameDirectory = (a: string, b: string, platform?: string) => {
  const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "")
  const left = norm(a)
  const right = norm(b)
  return isWindowsHost(platform) ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** True for Windows drive-letter paths when running on a non-Windows host (test-fixture/foreign path guard). */
export const isWindowsDrivePathOnPosix = (path: string, platform?: string): boolean =>
  !isWindowsHost(platform) && /^[A-Za-z]:[\\/]/.test(path)

export { isRecord }

const isString = (value: unknown): value is string => typeof value === "string"
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean"
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

/**
 * Recursively drops `undefined`-valued keys, rebuilding plain objects/arrays; `null` and non-plain
 * objects pass through. Why: RPC payloads must be strict JSON — a present-but-undefined write
 * (`record.pauseCause = undefined`) survives `structuredClone` and the host rejects the whole payload
 * (the `goal/get` HTTP 500 / dropped `changed` events on opencode 2.3.2). Sanitizing at the emit
 * choke point means no future `= undefined` write can reintroduce it.
 */
export const stripUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripUndefined)
  if (isRecord(value) && value.constructor === Object) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue
      out[key] = stripUndefined(entry)
    }
    return out
  }
  return value
}

const GOAL_STATUSES: ReadonlySet<string> = new Set(["active", "paused", "achieved", "impossible", "cleared", "failed"])
const PAUSE_CAUSES: ReadonlySet<string> = new Set(["cap", "stall", "user", "repeated_failure", "usage_limit"])
const isPauseCause = (value: unknown): value is PauseCause => isString(value) && PAUSE_CAUSES.has(value)
const isGoalStatus = (value: unknown): value is GoalStatus => isString(value) && GOAL_STATUSES.has(value)

const VERDICTS: ReadonlySet<string> = new Set(["met", "not_met", "impossible"])
const isVerdict = (value: unknown): value is Verdict => isString(value) && VERDICTS.has(value)

const NOTICE_KINDS: ReadonlySet<string> = new Set([
  "set",
  "status",
  "cleared",
  "achieved",
  "impossible",
  "paused",
  "resumed",
  "retry",
  "failed",
  "checkin",
  "error",
  "compact",
  "loop",
])
const isNoticeKind = (value: unknown): value is NoticeKind => isString(value) && NOTICE_KINDS.has(value)

const NOTICE_LEVELS: ReadonlySet<string> = new Set(["info", "success", "warning", "error"])
const isNoticeLevel = (value: unknown): value is NoticeLevel => isString(value) && NOTICE_LEVELS.has(value)

const isUsageSnapshot = (value: unknown): value is UsageSnapshot =>
  isRecord(value) &&
  isFiniteNumber(value.cost) &&
  isFiniteNumber(value.input) &&
  isFiniteNumber(value.output) &&
  isFiniteNumber(value.reasoning) &&
  isFiniteNumber(value.cacheRead) &&
  isFiniteNumber(value.cacheWrite)

const VERIFY_EXECUTION_MODES: ReadonlySet<string> = new Set(["command", "artifact", "reused-command", "reused-artifact", "skipped"])

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)

const isVerifyCheckType = (value: unknown): value is NonNullable<VerdictEntry["verification"]>["checks"][number]["type"] =>
  isString(value) && VERIFY_CHECK_TYPES.has(value)

const isVerifyCheckEvidence = (value: unknown): value is NonNullable<VerdictEntry["verification"]>["checks"][number] =>
  isRecord(value) &&
  isString(value.id) &&
  isVerifyCheckType(value.type) &&
  isString(value.command) &&
  isBoolean(value.required) &&
  isBoolean(value.scoped) &&
  isBoolean(value.pass) &&
  (value.code === null || isFiniteNumber(value.code)) &&
  (value.label === undefined || isString(value.label)) &&
  (value.timedOut === undefined || isBoolean(value.timedOut)) &&
  (value.tail === undefined || isString(value.tail)) &&
  (value.reason === undefined || isString(value.reason)) &&
  (value.source === undefined || (isString(value.source) && VERIFY_CHECK_SOURCES.has(value.source))) &&
  (value.evidenceMode === undefined || (isString(value.evidenceMode) && VERIFY_EVIDENCE_MODES.has(value.evidenceMode))) &&
  (value.runState === undefined || (isString(value.runState) && VERIFY_RUN_STATES.has(value.runState))) &&
  (value.scopeDecision === undefined || isString(value.scopeDecision)) &&
  (value.nextAction === undefined || isString(value.nextAction)) &&
  (value.durationMs === undefined || isFiniteNumber(value.durationMs)) &&
  (value.reused === undefined || isBoolean(value.reused)) &&
  (value.reusedFrom === undefined || isString(value.reusedFrom)) &&
  (value.parallel === undefined || isBoolean(value.parallel)) &&
  (value.concurrency === undefined || isFiniteNumber(value.concurrency)) &&
  (value.skipped === undefined || isBoolean(value.skipped)) &&
  (value.artifactPatterns === undefined || isStringArray(value.artifactPatterns)) &&
  (value.artifactMatched === undefined || isStringArray(value.artifactMatched)) &&
  (value.artifactMissing === undefined || isStringArray(value.artifactMissing)) &&
  (value.executionMode === undefined || (isString(value.executionMode) && VERIFY_EXECUTION_MODES.has(value.executionMode)))

const isVerifyTiming = (value: unknown): boolean =>
  isRecord(value) &&
  isFiniteNumber(value.totalMs) &&
  isFiniteNumber(value.concurrency) &&
  isBoolean(value.parallel) &&
  isFiniteNumber(value.reused) &&
  isFiniteNumber(value.executed) &&
  isFiniteNumber(value.skipped)

const isMalformedGoalCheck = (value: unknown): boolean =>
  isRecord(value) && isString(value.raw) && isString(value.reason)

const isVerdictVerificationMatrix = (value: unknown): value is NonNullable<VerdictEntry["verification"]> =>
  isRecord(value) &&
  isString(value.profile) &&
  isBoolean(value.broadGoal) &&
  isBoolean(value.pass) &&
  Array.isArray(value.checks) && value.checks.every(isVerifyCheckEvidence) &&
  Array.isArray(value.missing) && value.missing.every(isString) &&
  (value.coverageReasons === undefined || isStringArray(value.coverageReasons)) &&
  (value.timing === undefined || isVerifyTiming(value.timing)) &&
  (value.malformedGoalChecks === undefined || (Array.isArray(value.malformedGoalChecks) && value.malformedGoalChecks.every(isMalformedGoalCheck)))

const isLastVerification = (value: unknown): value is NonNullable<GoalSnapshot["lastVerification"]> =>
  isVerdictVerificationMatrix(value) && isFiniteNumber((value as unknown as Record<string, unknown>).at)

const PENDING_EVALUATION_PHASES: ReadonlySet<string> = new Set(["evaluate", "continue"])

/** Persisted owed evaluation step: guard every field the resume path reads before trusting it. */
const isPendingEvaluation = (value: unknown): value is NonNullable<GoalSnapshot["pendingEvaluation"]> =>
  isRecord(value) &&
  isFiniteNumber(value.turn) &&
  isFiniteNumber(value.tools) &&
  isString(value.condition) &&
  isString(value.phase) &&
  PENDING_EVALUATION_PHASES.has(value.phase) &&
  isFiniteNumber(value.at)

const isVerdictEntry = (value: unknown): value is VerdictEntry =>
  isRecord(value) &&
  isFiniteNumber(value.turn) &&
  isVerdict(value.verdict) &&
  isString(value.reason) &&
  isFiniteNumber(value.at) &&
  (value.toolCalls === undefined || isFiniteNumber(value.toolCalls)) &&
  (value.spend === undefined || isUsageSnapshot(value.spend)) &&
  (value.sha === undefined || isString(value.sha)) &&
  (value.verify === undefined || isVerdictVerify(value.verify)) &&
  (value.verification === undefined || isVerdictVerificationMatrix(value.verification))

const isLastVerify = (value: unknown): value is NonNullable<GoalSnapshot["lastVerify"]> =>
  isRecord(value) &&
  isString(value.command) &&
  (value.code === null || isFiniteNumber(value.code)) &&
  isFiniteNumber(value.at) &&
  (value.timedOut === undefined || isBoolean(value.timedOut)) &&
  (value.tail === undefined || isString(value.tail))

const isVerdictVerify = (value: unknown): value is NonNullable<VerdictEntry["verify"]> =>
  isRecord(value) &&
  isString(value.command) &&
  (value.code === null || isFiniteNumber(value.code)) &&
  (value.timedOut === undefined || isBoolean(value.timedOut)) &&
  (value.tail === undefined || isString(value.tail))

/** True when an optional field is absent or passes `check`; the validators here repeat this shape. */
const optional = (value: unknown, check: (candidate: unknown) => boolean): boolean =>
  value === undefined || check(value)

const isNonEmptyString = (value: unknown): value is string => isString(value) && value !== ""

/**
 * Structural check for a persisted GoalRecord: the same core the snapshot guard validates, so a record
 * the store restores is one the wire will not later drop whole. Optionals validate when present;
 * unknown extras are tolerated. Two legacy exceptions: `history` may be absent (adoption normalizes
 * it), and a terminal record may be unstamped (missing `startedAt` — prune's fail-closed
 * unstampedKept category). Live records must carry a finite `startedAt` (the snapshot timer origin).
 */
export const isGoalRecord = (value: unknown): value is GoalRecord => {
  if (!isRecord(value)) return false
  if (value.version !== 1) return false
  if (!isNonEmptyString(value.id) || !isNonEmptyString(value.sessionID) || !isString(value.directory) || !isString(value.condition)) return false
  if (!isGoalStatus(value.status)) return false
  if (!isFiniteNumber(value.setAt)) return false
  if ((value.status === "active" || value.status === "paused") && !isFiniteNumber(value.startedAt)) return false
  if (!isFiniteNumber(value.turns) || !isFiniteNumber(value.stall) || !isFiniteNumber(value.retries) || !isFiniteNumber(value.checkins)) return false
  if (value.history !== undefined && (!Array.isArray(value.history) || !value.history.every(isVerdictEntry))) return false
  // Optional additive fields: absent is fine (older records), present must validate.
  const optionals: ReadonlyArray<readonly [unknown, (candidate: unknown) => boolean]> = [
    [value.reason, isString], [value.pauseCause, isPauseCause], [value.failureLabel, isString], [value.verdict, isVerdict],
    [value.endedAt, isFiniteNumber], [value.baseline, isUsageSnapshot], [value.final, isUsageSnapshot],
    [value.historyDropped, (v) => isFiniteNumber(v) && v >= 0],
    [value.lastVerify, isLastVerify], [value.lastVerification, isLastVerification],
    [value.waitingSince, isFiniteNumber], [value.waitingSubagents, isFiniteNumber], [value.pendingEvaluation, isPendingEvaluation],
  ]
  for (const [field, check] of optionals) if (!optional(field, check)) return false
  return true
}

/**
 * Read-model check for RPC: the persisted core plus snapshot-only fields. Unlike the core, `history`
 * and a finite `startedAt` are required — a snapshot comes from an adopted live record.
 */
export const isGoalSnapshot = (value: unknown): value is GoalSnapshot => {
  if (!isGoalRecord(value)) return false
  const snapshot = value as GoalSnapshot
  if (!Array.isArray(snapshot.history) || !isFiniteNumber(snapshot.startedAt)) return false
  if (!isFiniteNumber(snapshot.elapsedMs) || !isBoolean(snapshot.evaluating) || !isBoolean(snapshot.waiting)) return false
  const optionals: ReadonlyArray<readonly [unknown, (candidate: unknown) => boolean]> = [
    [snapshot.queued, isBoolean], [snapshot.spend, isUsageSnapshot], [snapshot.contextSize, isFiniteNumber],
  ]
  for (const [field, check] of optionals) if (!optional(field, check)) return false
  return true
}

export const parseGoalSnapshot = (value: unknown): GoalSnapshot | undefined => (isGoalSnapshot(value) ? value : undefined)

/**
 * Narrows a `list` RPC output to the live goals it carries. Malformed entries are dropped one by one —
 * a single corrupt record must not hide every other live goal. Returns undefined only when the envelope
 * itself is unrecognizable.
 */
export const parseListGoalOutput = (value: unknown): GoalSnapshot[] | undefined => {
  if (!isRecord(value) || !Array.isArray(value.goals)) return undefined
  const out: GoalSnapshot[] = []
  for (const entry of value.goals as unknown[]) {
    const parsed = parseGoalSnapshot(entry)
    if (parsed) out.push(parsed)
  }
  return out
}

/**
 * Narrows the `goal` RPC's result. `undefined` means the payload was unusable — the caller keeps the
 * previously cached entry (the same posture as a failed fetch) instead of displaying or caching garbage.
 */
export const parseGetGoalOutput = (value: unknown): { readonly goal: GoalSnapshot | null } | undefined => {
  if (!isRecord(value)) return undefined
  const goal = value.goal
  if (goal === null) return { goal: null }
  const parsed = parseGoalSnapshot(goal)
  return parsed ? { goal: parsed } : undefined
}

/**
 * Narrows a `changed` event payload. `undefined` means drop the event. An explicitly null goal narrows to
 * null (the session's goal was cleared); a missing goal key and a present-but-malformed snapshot both drop
 * the event rather than blanking a live entry.
 */
export const parseChangedEvent = (value: unknown): { readonly sessionID: string; readonly goal: GoalSnapshot | null } | undefined => {
  if (!isRecord(value)) return undefined
  const sessionID = value.sessionID
  if (!isString(sessionID) || sessionID === "") return undefined
  const goal = value.goal
  if (goal === undefined) return undefined
  if (goal === null) return { sessionID, goal: null }
  const parsed = parseGoalSnapshot(goal)
  return parsed ? { sessionID, goal: parsed } : undefined
}

/** Narrows a `notice` event payload; `undefined` means drop the notice. */
export const parseNotice = (value: unknown): Notice | undefined => {
  if (!isRecord(value)) return undefined
  const { sessionID, kind, level, title, message } = value
  if (!isString(sessionID) || sessionID === "") return undefined
  if (!isNoticeKind(kind) || !isNoticeLevel(level)) return undefined
  if (!isString(title) || !isString(message)) return undefined
  return { sessionID, kind, level, title, message }
}

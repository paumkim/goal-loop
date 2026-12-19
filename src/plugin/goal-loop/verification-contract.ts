/**
 * Pure state transitions for work-loop verification.
 *
 * Diff hashes are normalized by the caller. This module treats them as opaque
 * strings so formatting-only edits cannot reset the retry budget.
 */

export type UnverifiedReason = "missing_evidence" | "failed_check" | "semantic_review"
export type LoopStatus = "running" | "unverified" | "escalated" | "verified"

export interface UnverifiedFailureReport {
  readonly reason: UnverifiedReason
  readonly diffHash: string
  readonly runId: string
  readonly failedChecks: readonly string[]
  readonly missingEvidence: readonly string[]
  readonly nextAction: string
  /** Number of retries already consumed for this normalized diff. */
  readonly retryCount: number
  readonly maxRetries: 1
}

/** Failure facts supplied by a run; the reducer owns the retry budget fields. */
export type UnverifiedFailureDetails = Omit<UnverifiedFailureReport, "retryCount" | "maxRetries">

export interface LoopState {
  readonly status: LoopStatus
  readonly goalAnchor: string
  readonly protectedPaths: readonly string[]
  readonly lastVerifiedDiffHash: string | null
  readonly lastReport: UnverifiedFailureReport | null
  readonly currentDiffHash: string | null
  readonly currentRunId: string | null
  readonly retryCount: number
  /** Whether one constrained narrowing fallback is still available. */
  readonly narrowingEnabled: boolean
}

export type LoopEvent =
  | { readonly type: "run-started"; readonly runId: string; readonly diffHash: string }
  | { readonly type: "verification-failed"; readonly report: UnverifiedFailureDetails }
  | { readonly type: "verification-succeeded"; readonly runId: string; readonly diffHash: string }
  | { readonly type: "human-input" }
  | { readonly type: "narrowing-requested"; readonly runId: string; readonly diffHash: string }

const MAX_RETRIES = 1

function isPresent(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isReason(value: unknown): value is UnverifiedReason {
  return value === "missing_evidence" || value === "failed_check" || value === "semantic_review"
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function hasValidRetryCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_RETRIES
}

function hasValidRunShape(state: LoopState): boolean {
  const runMissing = state.currentRunId === null
  const hashMissing = state.currentDiffHash === null
  return runMissing === hashMissing && isPresent(state.goalAnchor)
}

function isFreshRunId(state: LoopState, runId: string): boolean {
  return runId !== state.currentRunId && runId !== state.lastReport?.runId
}

function startRun(state: LoopState, runId: string, diffHash: string): LoopState {
  if (!isPresent(runId) || !isPresent(diffHash)) return state

  if (state.currentRunId === null || state.currentDiffHash === null) {
    if (state.status !== "running" || state.retryCount !== 0 || state.lastReport !== null) return state
    return { ...state, currentRunId: runId, currentDiffHash: diffHash }
  }

  if (state.status === "running" || !isFreshRunId(state, runId)) return state
  const sameHash = state.currentDiffHash === diffHash

  if (state.status === "unverified" && sameHash) {
    if (state.retryCount >= MAX_RETRIES) return state
    return {
      ...state,
      status: "running",
      currentRunId: runId,
      retryCount: state.retryCount + 1,
    }
  }

  // A new normalized hash starts a new attempt. The same hash cannot reopen
  // an escalated or verified run without human input.
  if (sameHash) return state
  return {
    ...state,
    status: "running",
    currentRunId: runId,
    currentDiffHash: diffHash,
    lastReport: null,
    retryCount: 0,
  }
}

function failRun(state: LoopState, report: UnverifiedFailureDetails): LoopState {
  if (state.status !== "running" || state.currentRunId !== report.runId || state.currentDiffHash !== report.diffHash) return state
  if (!isReason(report.reason) || !isPresent(report.nextAction)) return state
  if (!isStringArray(report.failedChecks) || !isStringArray(report.missingEvidence)) return state
  if (!hasValidRetryCount(state.retryCount)) return state

  const nextReport: UnverifiedFailureReport = {
    ...report,
    failedChecks: [...report.failedChecks],
    missingEvidence: [...report.missingEvidence],
    retryCount: state.retryCount,
    maxRetries: MAX_RETRIES,
  }
  const atCap = state.retryCount >= MAX_RETRIES
  return {
    ...state,
    status: atCap && !state.narrowingEnabled ? "escalated" : "unverified",
    lastReport: nextReport,
  }
}

function verifyRun(state: LoopState, runId: string, diffHash: string): LoopState {
  if (state.status !== "running" || state.currentRunId !== runId || state.currentDiffHash !== diffHash) return state
  if (!isPresent(runId) || !isPresent(diffHash)) return state
  return { ...state, status: "verified", lastVerifiedDiffHash: diffHash, lastReport: null }
}

function humanInput(state: LoopState): LoopState {
  return {
    ...state,
    status: "running",
    currentRunId: null,
    currentDiffHash: null,
    lastReport: null,
    retryCount: 0,
  }
}

function narrowRun(state: LoopState, event: Extract<LoopEvent, { type: "narrowing-requested" }>): LoopState {
  if (state.status !== "unverified" || !state.narrowingEnabled || state.retryCount < MAX_RETRIES) return state
  if (!isPresent(event.runId) || !isPresent(event.diffHash)) return state
  if (!isFreshRunId(state, event.runId) || event.diffHash === state.currentDiffHash) return state
  if (state.currentRunId === null || state.currentDiffHash === null || state.lastReport === null) return state
  if (state.lastReport.runId !== state.currentRunId || state.lastReport.diffHash !== state.currentDiffHash) return state
  if (state.protectedPaths.length === 0 || state.protectedPaths.some((path) => !isPresent(path))) return state

  return {
    ...state,
    status: "running",
    currentRunId: event.runId,
    currentDiffHash: event.diffHash,
    lastReport: null,
    // Narrowing consumes the fallback; it cannot repeatedly reset the budget.
    retryCount: MAX_RETRIES,
    narrowingEnabled: false,
  }
}

/** Apply one event without mutating the supplied state or event. */
export function transitionLoopState(state: LoopState, event: LoopEvent): LoopState {
  if (event.type !== "human-input" && (!hasValidRunShape(state) || !hasValidRetryCount(state.retryCount))) return state
  switch (event.type) {
    case "run-started":
      return startRun(state, event.runId, event.diffHash)
    case "verification-failed":
      return failRun(state, event.report)
    case "verification-succeeded":
      return verifyRun(state, event.runId, event.diffHash)
    case "human-input":
      return humanInput(state)
    case "narrowing-requested":
      return narrowRun(state, event)
    default:
      return state
  }
}

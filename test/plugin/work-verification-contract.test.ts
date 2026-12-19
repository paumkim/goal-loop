import { describe, expect, test } from "bun:test"
import { transitionLoopState } from "../../src/plugin/goal-loop/verification-contract.ts"
import type { LoopState, UnverifiedFailureDetails } from "../../src/plugin/goal-loop/verification-contract.ts"

const HASH_A = "sha256:normalized-a"
const HASH_B = "sha256:normalized-b"
const RUN_1 = "run-1"
const RUN_2 = "run-2"
const RUN_3 = "run-3"

function makeState(overrides: Partial<LoopState> = {}): LoopState {
  return {
    status: "running",
    goalAnchor: "goal-anchor",
    protectedPaths: ["src/protected.ts"],
    lastVerifiedDiffHash: null,
    lastReport: null,
    currentDiffHash: HASH_A,
    currentRunId: RUN_1,
    retryCount: 0,
    narrowingEnabled: false,
    ...overrides,
  }
}

function failureDetails(overrides: Partial<UnverifiedFailureDetails> = {}): UnverifiedFailureDetails {
  return {
    reason: "failed_check",
    diffHash: HASH_A,
    runId: RUN_1,
    failedChecks: ["typecheck"],
    missingEvidence: ["test output"],
    nextAction: "fix the failure and rerun the checks",
    ...overrides,
  }
}

function fail(state: LoopState, overrides: Partial<UnverifiedFailureDetails> = {}): LoopState {
  return transitionLoopState(state, { type: "verification-failed", report: failureDetails(overrides) })
}

describe("transitionLoopState verification budget", () => {
  test("allows one retry and escalates the next same-diff failure", () => {
    const firstFailure = fail(makeState())
    expect(firstFailure.status).toBe("unverified")
    expect(firstFailure.lastReport).toMatchObject({ retryCount: 0, maxRetries: 1 })

    const retry = transitionLoopState(firstFailure, { type: "run-started", runId: RUN_2, diffHash: HASH_A })
    expect(retry.status).toBe("running")
    expect(retry.retryCount).toBe(1)

    const secondFailure = fail(retry, { runId: RUN_2 })
    expect(secondFailure.status).toBe("escalated")
    expect(secondFailure.lastReport).toMatchObject({ runId: RUN_2, retryCount: 1, maxRetries: 1 })

    const beyondCap = transitionLoopState(secondFailure, { type: "run-started", runId: RUN_3, diffHash: HASH_A })
    expect(beyondCap).toBe(secondFailure)
  })

  test("re-executing the same normalized hash increments instead of resetting the count", () => {
    const firstFailure = fail(makeState())
    const reexecuted = transitionLoopState(firstFailure, { type: "run-started", runId: RUN_2, diffHash: HASH_A })

    expect(reexecuted.status).toBe("running")
    expect(reexecuted.currentRunId).toBe(RUN_2)
    expect(reexecuted.retryCount).toBe(1)
    expect(reexecuted.lastReport).toBe(firstFailure.lastReport)
  })

  test("a new normalized hash starts with a fresh retry budget", () => {
    const firstFailure = fail(makeState())
    const changed = transitionLoopState(firstFailure, { type: "run-started", runId: RUN_2, diffHash: HASH_B })

    expect(changed.status).toBe("running")
    expect(changed.currentDiffHash).toBe(HASH_B)
    expect(changed.retryCount).toBe(0)
    expect(changed.lastReport).toBeNull()

    const changedFailure = fail(changed, { runId: RUN_2, diffHash: HASH_B })
    expect(changedFailure.status).toBe("unverified")
    expect(changedFailure.lastReport?.retryCount).toBe(0)
  })

  test("whitespace-equivalent diffs share the caller-supplied normalized hash", () => {
    const normalizedHash = "sha256:whitespace-equivalent"
    const firstFailure = fail(makeState({ currentDiffHash: normalizedHash }), { diffHash: normalizedHash })
    const reexecuted = transitionLoopState(firstFailure, { type: "run-started", runId: RUN_2, diffHash: normalizedHash })

    expect(reexecuted.retryCount).toBe(1)
    expect(reexecuted.status).toBe("running")
  })

  test("human input resets the budget even for the same diff", () => {
    const firstFailure = fail(makeState())
    const retry = transitionLoopState(firstFailure, { type: "run-started", runId: RUN_2, diffHash: HASH_A })
    const escalated = fail(retry, { runId: RUN_2 })
    const reset = transitionLoopState(escalated, { type: "human-input" })

    expect(reset).toMatchObject({
      status: "running",
      currentRunId: null,
      currentDiffHash: null,
      lastReport: null,
      retryCount: 0,
    })

    const restarted = transitionLoopState(reset, { type: "run-started", runId: RUN_3, diffHash: HASH_A })
    expect(restarted.retryCount).toBe(0)
    expect(fail(restarted, { runId: RUN_3 }).status).toBe("unverified")
  })
})

describe("transitionLoopState narrowing and completion guards", () => {
  function cappedWithNarrowing(protectedPaths: readonly string[] = ["src/protected.ts"]): LoopState {
    const firstFailure = fail(makeState({ narrowingEnabled: true, protectedPaths }))
    const retry = transitionLoopState(firstFailure, { type: "run-started", runId: RUN_2, diffHash: HASH_A })
    return fail(retry, { runId: RUN_2 })
  }

  test("narrowing requires the cap, a fresh run, a changed hash, and protected paths", () => {
    const early = fail(makeState({ narrowingEnabled: true }))
    expect(transitionLoopState(early, { type: "narrowing-requested", runId: RUN_2, diffHash: HASH_B })).toBe(early)

    const capped = cappedWithNarrowing()
    const requests = [
      { type: "narrowing-requested", runId: RUN_2, diffHash: HASH_B },
      { type: "narrowing-requested", runId: RUN_3, diffHash: HASH_A },
    ] as const
    for (const request of requests) expect(transitionLoopState(capped, request)).toBe(capped)

    const withoutProtectedPaths = cappedWithNarrowing([])
    expect(transitionLoopState(withoutProtectedPaths, { type: "narrowing-requested", runId: RUN_3, diffHash: HASH_B })).toBe(withoutProtectedPaths)
  })

  test("valid narrowing consumes the fallback and preserves protected paths", () => {
    const capped = cappedWithNarrowing(["src/only.ts"])
    const narrowed = transitionLoopState(capped, { type: "narrowing-requested", runId: RUN_3, diffHash: HASH_B })

    expect(narrowed).toMatchObject({
      status: "running",
      currentRunId: RUN_3,
      currentDiffHash: HASH_B,
      protectedPaths: ["src/only.ts"],
      retryCount: 1,
      narrowingEnabled: false,
      lastReport: null,
    })
    expect(fail(narrowed, { runId: RUN_3, diffHash: HASH_B }).status).toBe("escalated")
    expect(transitionLoopState(narrowed, { type: "narrowing-requested", runId: RUN_3, diffHash: HASH_A })).toBe(narrowed)
  })

  test("only the active run can verify completion", () => {
    const verified = transitionLoopState(makeState(), { type: "verification-succeeded", runId: RUN_1, diffHash: HASH_A })

    expect(verified.status).toBe("verified")
    expect(verified.lastVerifiedDiffHash).toBe(HASH_A)
    expect(verified.lastReport).toBeNull()
    expect(transitionLoopState(verified, { type: "verification-succeeded", runId: RUN_1, diffHash: HASH_A })).toBe(verified)

    const stale = transitionLoopState(makeState(), { type: "verification-succeeded", runId: RUN_2, diffHash: HASH_A })
    expect(stale.status).toBe("running")
    expect(stale.lastVerifiedDiffHash).toBeNull()
  })

  test("stale failures and replacement of an active run fail closed", () => {
    const running = makeState()
    expect(fail(running, { runId: RUN_2 })).toBe(running)
    expect(transitionLoopState(running, { type: "run-started", runId: RUN_2, diffHash: HASH_B })).toBe(running)
  })

  test("a verified diff cannot be reopened without a new hash or human input", () => {
    const verified = transitionLoopState(makeState(), { type: "verification-succeeded", runId: RUN_1, diffHash: HASH_A })
    const reopened = transitionLoopState(verified, { type: "run-started", runId: RUN_2, diffHash: HASH_A })

    expect(reopened).toBe(verified)
    const changed = transitionLoopState(verified, { type: "run-started", runId: RUN_2, diffHash: HASH_B })
    expect(changed.status).toBe("running")
    expect(changed.retryCount).toBe(0)
  })
})

describe("transitionLoopState corrupt-state guards", () => {
  test("rejects missing goal anchors, mismatched run state, and invalid retry counters", () => {
    const noGoal = makeState({ goalAnchor: " " })
    expect(transitionLoopState(noGoal, { type: "verification-succeeded", runId: RUN_1, diffHash: HASH_A })).toBe(noGoal)

    const mismatched = makeState({ currentDiffHash: null })
    expect(transitionLoopState(mismatched, { type: "run-started", runId: RUN_2, diffHash: HASH_A })).toBe(mismatched)

    const invalidRetry = makeState({ retryCount: Number.NaN })
    expect(transitionLoopState(invalidRetry, { type: "run-started", runId: RUN_2, diffHash: HASH_A })).toBe(invalidRetry)
  })

  test("human input can clear a corrupt retry counter", () => {
    const reset = transitionLoopState(makeState({ retryCount: Number.NaN }), { type: "human-input" })
    expect(reset.retryCount).toBe(0)
    expect(reset.currentRunId).toBeNull()
    expect(reset.currentDiffHash).toBeNull()
  })
})

describe("failure report shape", () => {
  test("the reducer supplies the literal retry cap and copies evidence arrays", () => {
    const failedChecks = ["typecheck"]
    const missingEvidence = ["test output"]
    const state = fail(makeState(), { failedChecks, missingEvidence })

    expect(state.lastReport?.maxRetries).toBe(1)
    expect(state.lastReport?.reason).toBe("failed_check")
    expect(state.lastReport?.failedChecks).toEqual(failedChecks)
    expect(state.lastReport?.failedChecks).not.toBe(failedChecks)
    expect(state.lastReport?.missingEvidence).not.toBe(missingEvidence)
  })
})

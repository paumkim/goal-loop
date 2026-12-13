import { beforeEach, describe, expect, test } from "bun:test"
import { isUsageLimitError } from "../../src/core/errors/index.ts"
import { EvaluationCancelledError, EvaluationTimeoutError, EvaluatorVerdictError } from "../../src/runtime/evaluator.ts"
import { SID, flush, harness, met, notMet } from "./controller-harness.ts"

describe("GoalController", () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    h = harness()
  })

  test("idle check-ins stop after the cap until the user prompts", async () => {
    h = harness({ maxIdleCheckins: 1 })
    await h.set()
    h.setWork({ subagents: 0, shells: 1 })
    await h.turn()
    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.notices.at(-1)?.message).toContain("paused until you send another prompt")
    await h.turn()
    await h.clock.advance(10 * 60 * 60_000)
    expect(h.calls.synthetic).toHaveLength(1)
  })

  test("transient failures retry with capped backoff and fail at maxRetries", async () => {
    h = harness({ maxRetries: 5 })
    await h.set()
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { status: 529, message: "Overloaded" })
    expect(h.notices.at(-1)?.title).toBe("Goal still active")
    await h.clock.advance(15_000)
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.calls.synthetic[0].text).toContain("<goal-retry>")
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { message: "socket hang up, network error" })
    await h.clock.advance(60_000)
    expect(h.calls.synthetic).toHaveLength(2)
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { status: 503, message: "unavailable" })
    expect(h.controller.get(SID)?.status).toBe("active")
    await h.clock.advance(5 * 60_000)
    expect(h.calls.synthetic).toHaveLength(3)
    expect(h.controller.get(SID)?.status).toBe("active")
    // Two more transient failures exhaust the cap (retries 4 and 5).
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { message: "connection reset" })
    await h.clock.advance(5 * 60_000)
    expect(h.controller.get(SID)?.status).toBe("active")
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { message: "connection reset again" })
    expect(h.controller.get(SID)?.status).toBe("failed")
    expect(h.controller.get(SID)?.failureLabel).toBe("execution retries exhausted")
  })

  test("a Retry-After beyond the timer maximum is clamped to 2^31-1ms instead of overflowing the timer", async () => {
    h = harness({ checkinMinutes: 0, maxRetries: 0 })
    await h.set()
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { status: 429, message: "slow down", retryAfterMs: 3_000_000_000 })
    expect(h.notices.at(-1)?.message).toContain("retrying in 596h 31m")
    await h.clock.advance(2_147_483_646)
    expect(h.calls.synthetic).toHaveLength(0)
    await h.clock.advance(1)
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.calls.synthetic[0].text).toContain("<goal-retry>")
  })

  test("queued stays false during retry backoff and flips only when the retry continuation is dispatched", async () => {
    await h.set()
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { status: 529, message: "Overloaded" })
    // No steer dispatched during backoff.
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
    expect(h.calls.synthetic).toHaveLength(0)
    await h.clock.advance(14_999)
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
    expect(h.calls.synthetic).toHaveLength(0)
    await h.clock.advance(1)
    await flush()
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.controller.snapshot(SID)?.queued).toBe(true)
  })

  test("a failed continuation steer keeps the goal active and retries after the continue window", async () => {
    await h.set()
    h.verdicts.push(notMet("tests still failing"))
    h.setSyntheticError(new Error("session is gone"))
    await h.turn()
    // The steer never landed: the goal stays active, drops the queued flag, and says why.
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
    expect(h.notices.at(-1)?.title).toBe("Goal still active")
    expect(h.notices.at(-1)?.message).toContain("Could not continue (session is gone)")
    expect(h.notices.at(-1)?.message).toContain("retrying in 1m")
    expect(h.calls.synthetic).toHaveLength(1)
    // The scheduled retry re-dispatches the continuation once the window passes.
    await h.clock.advance(60_000)
    expect(h.calls.synthetic).toHaveLength(2)
    expect(h.controller.snapshot(SID)?.queued).toBe(true)
  })

  test("a scheduled continuation retry is dropped once the goal is no longer active", async () => {
    await h.set()
    h.verdicts.push(notMet("tests still failing"))
    h.setSyntheticError(new Error("session is gone"))
    await h.turn()
    expect(h.calls.synthetic).toHaveLength(1)
    h.controller.clear(SID)
    await h.clock.advance(60_000)
    expect(h.calls.synthetic).toHaveLength(1)
  })

  test("fatal failures clear the goal; rate limits retry with long backoff and never pause", async () => {
    await h.set()
    h.controller.onExecutionFailed(SID, { status: 401, message: "invalid api key" })
    expect(h.controller.get(SID)?.status).toBe("failed")
    expect(h.controller.get(SID)?.reason).toContain("Run /goal again")
    expect(h.controller.get(SID)?.failureLabel).toBe("authentication failure")

    await h.set()
    h.controller.onExecutionFailed(SID, { status: 429, message: "slow down" })
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.notices.at(-1)?.title).toBe("Goal still active")
    const before = h.calls.synthetic.length
    await h.clock.advance(15 * 60_000)
    expect(h.calls.synthetic.length).toBeGreaterThan(before)
    expect(h.controller.get(SID)?.status).toBe("active")
  })

  test("checkinMinutes 0 disables idle check-in nudges, not retries", async () => {
    h = harness({ checkinMinutes: 0 })
    await h.set()
    h.controller.onExecutionFailed(SID, { status: 529, message: "Overloaded" })
    expect(h.controller.get(SID)?.status).toBe("active")
    await h.clock.advance(15_000)
    expect(h.calls.synthetic).toHaveLength(1)
  })

  test("user interrupt pauses; shutdown keeps the goal active", async () => {
    await h.set()
    h.controller.onExecutionInterrupted(SID, "shutdown")
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
    h.controller.onExecutionInterrupted(SID, "user")
    expect(h.controller.get(SID)?.status).toBe("paused")
  })

  test("inactivity interruption keeps queued false during backoff and flips only at retry dispatch", async () => {
    await h.set()
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionInterrupted(SID, "inactivity")
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
    expect(h.calls.synthetic).toHaveLength(0)
    await h.clock.advance(14_999)
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
    await h.clock.advance(1)
    await flush()
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.controller.snapshot(SID)?.queued).toBe(true)
  })

  test("evaluator errors fail the goal at maxRetries", async () => {
    h = harness({ maxRetries: 1 })
    await h.set()
    h.verdicts.push(new Error("boom"))
    await h.turn()
    expect(h.controller.get(SID)?.retries).toBe(1)
    expect(h.controller.get(SID)?.status).toBe("failed")
    expect(h.controller.get(SID)?.failureLabel).toBe("evaluator retries exhausted")
  })
  test("an evaluator timeout surfaces as a named timeout in the notice and retries with bounded backoff", async () => {
    await h.set()
    h.verdicts.push(new EvaluationTimeoutError("evaluator timed out after 120s (attempt 1/3)"))
    await h.turn()
    expect(h.controller.get(SID)?.retries).toBe(1)
    expect(h.controller.get(SID)?.status).toBe("active")
    const notice = h.notices.at(-1)
    expect(notice?.title).toBe("Goal still active")
    expect(notice?.message).toContain("Evaluator failed")
    expect(notice?.message).toContain("evaluator timed out after 120s")
    expect(notice?.message).toContain("retrying in 10s")
    // Bounded backoff: the next failure backs off to 30s, and no unreadable-verdict loop with no progress.
    h.verdicts.push(new EvaluationTimeoutError("evaluator timed out after 120s (attempt 1/3)"))
    await h.clock.advance(10_000)
    expect(h.controller.get(SID)?.retries).toBe(2)
    expect(h.notices.at(-1)?.message).toContain("retrying in 30s")
  })

  test("an unreadable native verdict pauses the goal instead of re-arming the worker into a loop", async () => {
    h = harness({ maxRetries: 3 })
    await h.set()
    h.verdicts.push(new EvaluatorVerdictError("no usable evaluator subagent verdict: unreadable verdict: evaluator subagent returned no authoritative verdict/met field"))
    await h.turn()
    const paused = h.controller.get(SID)
    expect(paused?.status).toBe("paused")
    expect(paused?.pauseCause).toBe("repeated_failure")
    expect(paused?.reason).toContain("no usable evaluator subagent verdict")
    const notice = h.notices.at(-1)
    expect(notice?.title).toBe("Goal paused")
    expect(notice?.kind).toBe("paused")
    // No continuation steer on this turn, and no retry timer: the wake→delegate→garbage loop is broken.
    expect(h.requests.length).toBe(1)
    expect(h.clock.pending).toBe(0)
    // A user message resumes; a real verdict then completes the goal.
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.status).toBe("active")
    h.verdicts.push(met("recovered on a fresh verdict"))
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

  test("a cancelled judge child pauses the goal instead of leaving the pill on checking", async () => {
    h = harness({ maxRetries: 3 })
    await h.set()
    h.verdicts.push(new EvaluationCancelledError("The evaluator child was cancelled (user) before a verdict."))
    await h.turn()
    const paused = h.controller.get(SID)
    // The user stopped the judge: the goal converges on a resumable pause, not a retry against a judge
    // they just cancelled and not an active record stuck mid-evaluation.
    expect(paused?.status).toBe("paused")
    expect(paused?.pauseCause).toBe("user")
    expect(paused?.reason).toContain("cancelled (user)")
    expect(paused?.pendingEvaluation).toBeUndefined()
    expect(h.controller.snapshot(SID)?.evaluating).toBeFalse()
    expect(h.requests.length).toBe(1)
    expect(h.clock.pending).toBe(0) // no retry timer: a cancelled judge is never respawned
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.status).toBe("active")
  })

  test("an evaluator free-usage limit pauses the goal and waits for a message instead of retrying forever", async () => {
    h = harness({ maxRetries: 1 })
    await h.set()
    h.verdicts.push(new Error("Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going"))
    await h.turn()
    // Even with maxRetries=1, a self-clearing usage limit must never exhaust the cap or fail the goal.
    // It pauses outright — like the upstream plugin — rather than spinning on a 15m retry timer forever.
    const paused = h.controller.get(SID)
    expect(paused?.status).toBe("paused")
    expect(paused?.pauseCause).toBe("usage_limit")
    expect(paused?.retries).toBe(1)
    const notice = h.notices.at(-1)
    expect(notice?.title).toBe("Goal paused")
    expect(notice?.kind).toBe("paused")
    expect(notice?.message).toContain("Free usage limit reached")
    expect(notice?.message).toContain("evaluator.model")
    expect(notice?.message).toContain("send a message to resume")
    // No retry timer is armed: advancing the clock never re-evaluates on its own.
    const requestsBefore = h.requests.length
    await h.clock.advance(2 * 60 * 60_000)
    expect(h.requests.length).toBe(requestsBefore)
    expect(h.controller.get(SID)?.status).toBe("paused")
    // A user message resumes; once the quota window clears the next verdict lands.
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.get(SID)?.pauseCause).toBeUndefined()
    h.verdicts.push(met("recovered after the quota window reset"))
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

  test("isUsageLimitError is narrowly scoped to usage/rate limits", () => {
    expect(isUsageLimitError(new Error("Free usage limit reached"))).toBe(true)
    expect(isUsageLimitError(new Error("rate limit exceeded"))).toBe(true)
    expect(isUsageLimitError({ status: 429, message: "too many requests" })).toBe(true)
    expect(isUsageLimitError("usage limit reached")).toBe(true)
    expect(isUsageLimitError(new Error("boom"))).toBe(false)
    expect(isUsageLimitError(new Error("insufficient credit balance"))).toBe(false)
    expect(isUsageLimitError(new Error("evaluator timed out after 120s"))).toBe(false)
    // An array is not a record, even when it carries the signal fields as props.
    expect(isUsageLimitError(Object.assign([], { status: 429, message: "too many requests" }))).toBe(false)
  })

  test("isUsageLimitError ignores non-quota errors that merely mention a limit", () => {
    // A bare "rate/usage/free usage limit" phrase is not a quota signal. The old detector matched the phrase
    // anywhere, so these ordinary evaluator failures paused the goal as a fake free-usage limit.
    const nonQuota = [
      "KiloCode-Free usage is available on this key",
      "no rate limit is configured for this model",
      "rate limit settings are documented at example.com",
      "usage limit was not reached",
      "no usage limit reached",
      "free usage is permitted for this account",
      "evaluator child failed (evaluator timed out after 120s)",
    ]
    for (const message of nonQuota) expect(isUsageLimitError(new Error(message))).toBe(false)

    // The same phrases in structured provider fields must not be codes either. The old QUOTA_CODE regex
    // matched a bare "rate limit"/"usage limit" anywhere, so these ordinary failures paused the goal.
    for (const record of [
      { type: "rate limit settings are documented at example.com", message: "invalid argument" },
      { type: "usage limit settings", message: "config error" },
      { type: "no rate limit is configured for this model", message: "model loaded" },
      { name: "rate limit helper", message: "unrelated failure" },
      { code: "usage limit policy", message: "unrelated" },
    ]) expect(isUsageLimitError(record)).toBe(false)

    // Genuine code/status signals still fire, including in a plain object thrown by a provider.
    expect(isUsageLimitError({ type: "rate_limit_error", message: "provider rejected the request" })).toBe(true)
    expect(isUsageLimitError({ code: "tpm_rate_limit_exceeded", message: "Provider returned error" })).toBe(true)
    expect(isUsageLimitError({ status: "429", message: "quota" })).toBe(true)
    expect(isUsageLimitError({ status: 500, message: "Free usage limit reached" })).toBe(true)
  })

  test("a rejecting durable save is logged as unwritten and the next identical commit retries", async () => {
    const warns: Array<{ message: string; extra?: unknown }> = []
    const h = harness({ log: { info() {}, warn: (message: string, extra?: unknown) => void warns.push({ message, extra }), error() {} } })
    const realSave = h.store.save.bind(h.store)
    const attempts: string[] = []
    let rejectNext = true
    // The store port promises Promise<boolean>, but a storage fault at the port boundary may reject:
    // the controller must normalize that to "did not land" instead of leaking an unhandled rejection.
    h.store.save = (record) => {
      attempts.push(JSON.stringify(record))
      if (rejectNext) {
        rejectNext = false
        return Promise.reject(new Error("storage fault at the port boundary"))
      }
      return realSave(record)
    }
    await h.set()
    expect(warns.map((w) => w.message)).toContain("goal record save failed; treated as unwritten")
    expect(attempts).toHaveLength(1)
    expect(h.storage.data.size).toBe(0)
    // Nothing changed in the record, so only the dropped no-op marker can make this commit retry the write.
    await h.controller.onUserPrompt(SID)
    expect(attempts).toHaveLength(2)
    expect(attempts[1]).toBe(attempts[0])
    expect(h.storage.data.size).toBe(1)
  })

  test("a non-quota evaluator error mentioning limits retries instead of pausing with usage_limit", async () => {
    h = harness({ maxRetries: 3 })
    await h.set()
    h.verdicts.push(new Error("evaluator child failed: rate limit settings are documented in the provider docs"))
    await h.turn()
    const record = h.controller.get(SID)
    expect(record?.status).toBe("active")
    expect(record?.pauseCause).toBeUndefined()
    expect(h.notices.at(-1)?.title).toBe("Goal still active")
    expect(h.notices.at(-1)?.message).not.toContain("usage limit")
    h.controller.onUserPrompt(SID)
    h.verdicts.push(met("recovered after the transient evaluator failure"))
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })
  test("a judge failure after a wake superseded it is not charged as a goal failure", async () => {
    await h.set()
    // The wake aborts the judge generation, which then rejects. The failure belongs to the superseded
    // execution: it must not count a retry or surface as a failure of the goal.
    h.verdicts.push(async () => {
      h.controller.onExecutionStarted(SID)
      throw new Error("judge exploded after the wake")
    })
    await h.turn()
    expect(h.controller.get(SID)?.pendingEvaluation).toBeUndefined()
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.get(SID)?.retries).toBe(0)
    expect(h.notices.some((n) => n.kind === "retry")).toBeFalse()
  })

})

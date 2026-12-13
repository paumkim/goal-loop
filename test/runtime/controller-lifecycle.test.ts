import { beforeEach, describe, expect, test } from "bun:test"
import type { EvaluationRequest } from "../../src/runtime/ports.ts"
import { SID, flush, MemoryStorage, harness, met, notMet } from "./controller-harness.ts"

describe("GoalController", () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    h = harness()
  })

  test("showPlanning paints a transient queued bar before the record exists", () => {
    h.controller.showPlanning(SID, "  replay: hi.  ")
    const snapshot = h.changes.at(-1)
    expect(snapshot?.condition).toBe("  replay: hi.  ")
    expect(snapshot?.status).toBe("active")
    expect(snapshot?.queued).toBe(true)
    expect(snapshot?.evaluating).toBe(false)
    expect(snapshot?.turns).toBe(0)
    // Transient: no live record is created, so a later arm is the authoritative snapshot.
    expect(h.controller.get(SID)).toBeUndefined()
    expect(h.calls.prompts).toHaveLength(0)
  })

  test("a revoked history carrier folds to absent on restore instead of throwing", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("restore me")
    await first.store.flush()
    const record = { ...(storage.data.get(`goal/v1/${SID}`) as Record<string, unknown>) }
    const handle = Proxy.revocable([], {})
    handle.revoke()
    record.history = handle.proxy
    // MemoryStorage clones on read, and a revoked proxy cannot be cloned: hand the record back raw.
    class RawStorage extends MemoryStorage {
      override get = async (key: string) => (key === `goal/v1/${SID}` ? record : undefined)
      override scan = async () => ({ entries: [{ key: `goal/v1/${SID}`, value: record }] })
    }
    const second = harness({}, new RawStorage())
    expect(await second.controller.restore()).toBe(0)
  })

  test("setting a goal starts a turn with the condition as the directive", async () => {
    await h.set("lint is clean")
    expect(h.calls.prompts).toHaveLength(1)
    expect(h.calls.prompts[0].text).toContain("lint is clean")
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.notices.at(-1)?.kind).toBe("set")
  })

  test("the commit rule reaches the agent on the first turn and on every continuation", async () => {
    h = harness({}, new MemoryStorage(), { required: true, branch: "dev", reason: "test" })
    await h.set("lint is clean")
    expect(h.calls.prompts[0].text).toContain("`dev` branch")
    h.verdicts.push(notMet("lint still fails"))
    await h.turn()
    expect(h.calls.synthetic[0].text).toContain("`dev` branch")
  })

  test("no commit rule when the session is not in a repository", async () => {
    await h.set("lint is clean")
    expect(h.calls.prompts[0].text).not.toContain("commit")
  })

  test("not met -> continuation turn carrying the evaluator reason; met -> achieved", async () => {
    await h.set()
    h.verdicts.push(notMet("2 tests still fail"))
    await h.turn()
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.calls.synthetic[0].text).toContain("2 tests still fail")
    expect(h.calls.synthetic[0].resume).toBe(true)
    expect(h.controller.get(SID)?.turns).toBe(1)

    h.verdicts.push(met("all 40 tests pass"))
    await h.turn()
    const goal = h.controller.get(SID)!
    expect(goal.status).toBe("achieved")
    expect(goal.turns).toBe(2)
    expect(goal.endedAt).toBeDefined()
    // Regression: a met verdict on a plain goal is terminal — evaluate() must not fall through to the
    // continuation dispatch and re-arm the achieved goal (turn 3 steer seen before the fix).
    expect(h.calls.synthetic).toHaveLength(1)
    // The verdict outcome note is retired (LXVII): the steer resumes the goal, and no synthetic note rides the achievement.
    expect(h.calls.synthetic.some((synthetic) => String(synthetic.description ?? "").startsWith("Goal achieved"))).toBe(false)
    expect(h.notices.some((n) => n.kind === "achieved")).toBeTrue()
  })
  test("an empty verdict reason leaves no reason key on the record", async () => {
    await h.set()
    h.verdicts.push(met(""))
    await h.turn()
    const goal = h.controller.get(SID)!
    expect(goal.status).toBe("achieved")
    expect(Object.prototype.hasOwnProperty.call(goal, "reason")).toBe(false)
  })

  test("an abstain result emits no verdict and mutates no goal state", async () => {
    await h.set()
    const before = h.controller.get(SID)!
    expect(before.turns).toBe(0)
    h.verdicts.push({ verdict: "not_met", reason: "evaluation deferred: no fresh evidence from a finished turn", abstain: "no-fresh-evidence" })
    await h.turn()
    const after = h.controller.get(SID)!
    expect(after.turns).toBe(0)
    expect(after.history).toHaveLength(0)
    expect(after.verdict).toBeUndefined()
    expect(after.status).toBe("active")
    expect(after.pendingEvaluation).toBeUndefined()
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.notices.some((n) => n.kind === "achieved" || n.kind === "failed")).toBe(false)
  })

  test("the parent-active abstention settles no state and arms no deferral", async () => {
    await h.set()
    h.verdicts.push({
      verdict: "not_met",
      reason: "evaluator backoff: parent session is still active and has not reported a summary",
      abstain: "parent-active-no-summary",
    })
    await h.turn()
    const after = h.controller.get(SID)!
    expect(after.turns).toBe(0)
    expect(after.history).toHaveLength(0)
    expect(after.pendingEvaluation).toBeUndefined()
    expect(after.waitingSince).toBeUndefined()
    expect(h.calls.synthetic).toHaveLength(0)
  })

  test("a no-fresh-evidence abstention re-judges on a short timer instead of stranding the goal", async () => {
    await h.set()
    // The gate reads the digest before the finished turn's last reply lands: no verdict, no state change.
    h.verdicts.push({ verdict: "not_met", reason: "evaluation deferred: no fresh evidence from a finished turn", abstain: "no-fresh-evidence" })
    await h.turn()
    const deferred = h.controller.get(SID)!
    expect(deferred.turns).toBe(0)
    expect(deferred.pendingEvaluation).toBeUndefined()
    expect(deferred.waitingSince).toBeUndefined()

    // The reply lands; the bounded re-read spawns the judge and lands a verdict with no new user prompt.
    h.verdicts.push(met("judged after the late report"))
    await h.clock.advance(2_000)
    const after = h.controller.get(SID)!
    expect(after.status).toBe("achieved")
    expect(after.history).toHaveLength(1)
    expect(after.reason).toContain("judged after the late report")
  })

  test("abstention re-reads are bounded so a reportless turn cannot retry forever", async () => {
    await h.set()
    for (let i = 0; i < 6; i++) {
      h.verdicts.push({ verdict: "not_met", reason: "evaluation deferred: no fresh evidence from a finished turn", abstain: "no-fresh-evidence" })
    }
    await h.turn()
    for (let i = 0; i < 6; i++) await h.clock.advance(2_000)
    expect(h.requests).toHaveLength(5) // the turn plus four bounded re-reads
    expect(h.controller.get(SID)?.status).toBe("active")
  })

  test("evaluate pins owner-in-flight false at a genuine turn end", async () => {
    await h.set()
    h.verdicts.push(met())
    await h.turn()
    // The gate used to re-read ownerActive() inside nativeVerdict, after onExecutionSucceeded had already
    // cleared `running`; the trigger must now supply the signal explicitly so a real turn end stays judgeable.
    const seen = h.requests[0] as EvaluationRequest & { ownerInFlight?: boolean }
    expect(h.requests).toHaveLength(1)
    expect(seen.ownerInFlight).toBe(false)
  })

  test("evaluate pins owner-in-flight true on a deferred drain re-evaluation", async () => {
    await h.set()
    let checks = 0
    h.setBusyFn(async () => (++checks === 3 ? { subagents: 2, shells: 0 } : { subagents: 0, shells: 0 }))
    h.verdicts.push({
      verdict: "not_met",
      reason: "evaluation deferred: sessions are still active",
      abstain: "active-sessions",
    })
    await h.turn()
    h.setBusyFn(undefined)
    h.verdicts.push(met("judged after drain"))
    await h.controller.onBackgroundDrained()
    await flush()
    // A drain re-check lands outside a finished-turn boundary; the gate needs to know the owner may still
    // be in its window even though `running` was cleared at the earlier turn end.
    const seen = h.requests[1] as EvaluationRequest & { ownerInFlight?: boolean }
    expect(h.requests).toHaveLength(2)
    expect(seen.ownerInFlight).toBe(true)
  })

  test("an active-sessions abstention defers and resumes on drain instead of dropping the turn", async () => {
    await h.set()
    // Turn-end and acceptance-boundary checks are clean; workers show up at the judge gate, which abstains.
    let checks = 0
    h.setBusyFn(async () => (++checks === 3 ? { subagents: 2, shells: 0 } : { subagents: 0, shells: 0 }))
    h.verdicts.push({
      verdict: "not_met",
      reason: "evaluation deferred: sessions are still active",
      abstain: "active-sessions",
    })
    await h.turn()
    const waiting = h.controller.get(SID)!
    expect(waiting.turns).toBe(0)
    expect(waiting.history).toHaveLength(0)
    expect(waiting.verdict).toBeUndefined()
    expect(waiting.pendingEvaluation).toBeUndefined()
    expect(typeof waiting.waitingSince).toBe("number")
    expect(h.changes.at(-1)?.waiting).toBeTrue()
    expect(h.calls.synthetic).toHaveLength(0)

    // No new parent prompt: the workers' drain re-runs this turn's evaluation.
    h.setBusyFn(undefined)
    h.verdicts.push(met("judged after drain"))
    await h.controller.onBackgroundDrained()
    await flush()
    const after = h.controller.get(SID)!
    expect(after.status).toBe("achieved")
    expect(after.history).toHaveLength(1)
    expect(after.reason).toContain("judged after drain")
    expect(after.waitingSince).toBeUndefined()
  })

  test("an active-sessions abstention whose busy check is unreadable stays deferred and retries", async () => {
    await h.set()
    // Only the judge-gate check (the third) fails: the turn-end checks are clean, so the evaluator runs.
    let checks = 0
    h.setBusyFn(async () => {
      if (++checks === 3) throw new Error("busy check failed")
      return { subagents: 0, shells: 0 }
    })
    h.verdicts.push({ verdict: "not_met", reason: "evaluation deferred: sessions are still active", abstain: "active-sessions" })
    await h.turn()
    const waiting = h.controller.get(SID)!
    // Unknown background state is not a verdict: the turn carries its tools forward and re-checks later.
    expect(waiting.turns).toBe(0)
    expect(waiting.history).toHaveLength(0)
    expect(waiting.verdict).toBeUndefined()
    expect(typeof waiting.waitingSince).toBe("number")
    expect(h.clock.pending).toBe(1)

    // Recovery: the retry reads a drained background and lands the verdict with no new prompt.
    h.setBusyFn(undefined)
    h.setWork({ subagents: 0, shells: 0 })
    h.verdicts.push(met("judged after the busy check recovered"))
    await h.clock.advance(15_000)
    const after = h.controller.get(SID)!
    expect(after.status).toBe("achieved")
    expect(after.reason).toContain("judged after the busy check recovered")
    expect(after.waitingSince).toBeUndefined()
  })

  test("an active-sessions abstention whose workload drained between the gate and the check is judged at once", async () => {
    await h.set()
    // The workers finished in the window between the gate's abstention and the post-abstention check:
    // re-judge the same turn now instead of deferring for a drain that already happened.
    h.setBusyFn(async () => ({ subagents: 0, shells: 0 }))
    h.verdicts.push({ verdict: "not_met", reason: "evaluation deferred: sessions are still active", abstain: "active-sessions" })
    h.verdicts.push(met("drained before the re-check"))
    await h.turn()
    const after = h.controller.get(SID)!
    expect(h.requests).toHaveLength(2)
    expect(after.status).toBe("achieved")
    expect(after.reason).toContain("drained before the re-check")
    expect(after.waitingSince).toBeUndefined()
  })

  test("an impossible verdict is terminal: it does not re-arm the goal", async () => {
    await h.set()
    h.verdicts.push({ verdict: "impossible", reason: "the target cannot be built here" })
    await h.turn()
    const goal = h.controller.get(SID)!
    expect(goal.status).toBe("impossible")
    // Regression: like met, an impossible verdict must not fall through to the continuation dispatch.
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.notices.some((n) => n.kind === "impossible")).toBeTrue()
  })
  test("terminal settle: exactly one outcome-story notice per terminal path", async () => {
    // Every terminal path now routes through the single settleTerminal helper (finish -> outcome story ->
    // one notice). Pin the achieved message shape so a future split cannot double-announce or drop the story.
    await h.set()
    h.verdicts.push(met("all 40 tests pass"))
    await h.turn()
    const achieved = h.notices.filter((n) => n.kind === "achieved")
    expect(achieved).toHaveLength(1)
    expect(achieved[0]!.title).toBe("Goal achieved in 1 turn")
    expect(achieved[0]!.message).toContain("1 turn")
    expect(achieved[0]!.message).toContain("all 40 tests pass")

    // Fatal failure is the fourth caller of the same helper: one `failed` notice, story body carrying the reason.
    h = harness()
    await h.set()
    h.controller.onExecutionFailed(SID, { status: 401, message: "invalid api key" })
    const failed = h.notices.filter((n) => n.kind === "failed")
    expect(failed).toHaveLength(1)
    expect(failed[0]!.title).toBe("Goal failed")
    expect(failed[0]!.message).toContain("Run /goal again")
  })

  test("the outcome toast carries the story: turns · wall time · reason", async () => {
    h = harness()
    await h.set()
    h.clock.t += 125_000
    h.verdicts.push(met("all 40 tests pass"))
    await h.turn()
    const notice = h.notices.at(-1)
    expect(notice?.kind).toBe("achieved")
    expect(notice?.message).toContain("1 turn · 2m 05s")
    expect(notice?.message).toContain("all 40 tests pass")
  })

  test("evaluator receives turn number, elapsed time and spend since the goal was set", async () => {
    await h.set()
    h.clock.t += 90_000
    h.setUsage({ cost: 3, input: 600, output: 60, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    h.verdicts.push(notMet())
    await h.turn()
    expect(h.requests[0]).toMatchObject({ turn: 1, elapsedMs: 90_000, spend: { cost: 2, input: 500, output: 50 } })
  })

  test("verdict entries carry the per-turn spend delta — arm-seeded, then against the previous reading", async () => {
    h = harness()
    await h.set()
    h.setUsage({ cost: 3, input: 600, output: 60, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    h.verdicts.push(notMet("first"))
    await h.turn()
    h.setUsage({ cost: 6, input: 900, output: 90, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    h.verdicts.push(met("done"))
    await h.turn()
    const goal = h.controller.get(SID)!
    // Turn 1 diffs against the arm-time reading (the default fixture: cost 1, input 100).
    expect(goal.history[0]?.spend).toMatchObject({ cost: 2, input: 500, output: 50 })
    // Turn 2 diffs against turn 1 — not against the arm — never cumulative-since-set.
    expect(goal.history[1]?.spend).toMatchObject({ cost: 3, input: 300, output: 30 })
  })

  test("a verdict entry records no spend when the host cannot measure it", async () => {
    h = harness()
    await h.set()
    h.setUsageFn(async () => {
      throw new Error("usage unavailable")
    })
    h.verdicts.push(notMet("no numbers this turn"))
    await h.turn()
    expect(h.controller.get(SID)?.history[0]?.spend).toBeUndefined()
  })

  test("impossible clears the goal", async () => {
    await h.set()
    h.verdicts.push({ verdict: "impossible", reason: "the API does not exist" })
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("impossible")
    expect(h.controller.live(SID)).toBeUndefined()
  })

  test("stall guard pauses after N turns without tool use, and a user prompt resumes", async () => {
    h = harness({ stallTurns: 3 })
    await h.set()
    for (let i = 0; i < 3; i++) {
      h.verdicts.push(notMet())
      await h.turn(0)
    }
    expect(h.controller.get(SID)?.status).toBe("paused")
    expect(h.calls.synthetic).toHaveLength(2)
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.get(SID)?.stall).toBe(0)
  })

  test("a no-op commit is not saved or emitted twice", async () => {
    const storage = new MemoryStorage()
    let sets = 0
    const originalSet = storage.set
    storage.set = async (key: string, value: unknown) => {
      sets += 1
      return originalSet(key, value)
    }
    h = harness({}, storage)
    await h.set()
    expect(sets).toBe(1)
    expect(h.changes).toHaveLength(1)
    // User prompt on an already-active goal changes nothing in the record: no write, no re-render.
    h.controller.onUserPrompt(SID)
    expect(sets).toBe(1)
    expect(h.changes).toHaveLength(1)
    // A real change (a turn evaluated) still persists and emits.
    h.verdicts.push(notMet())
    await h.turn()
    expect(sets).toBeGreaterThan(1)
    expect(h.changes.length).toBeGreaterThan(1)
  })

})

describe("goal start failure", () => {
  test("a rejected start prompt marks the goal failed and rethrows", async () => {
    const h = harness()
    h.queuePrompt(new Error("host down"))
    await expect(h.set()).rejects.toThrow("host down")
    expect(h.controller.get(SID)?.status).toBe("failed")
    expect(h.controller.get(SID)?.reason).toContain("Could not start the goal: host down")
  })

  test("a rejection from a superseded arm leaves the newer goal untouched", async () => {
    const h = harness()
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_, rejectPromise) => { reject = rejectPromise })
    h.queuePrompt(pending)
    // Attach the outcome handler before releasing: the rejection must never be unhandled.
    const first = h.set("first").catch((error: Error) => error)
    await flush()
    // The second command replaces the first goal before the first arm's prompt rejects.
    await h.set("second")
    reject(new Error("host down"))
    expect(await first).toBeInstanceOf(Error)
    expect(h.controller.get(SID)?.condition).toBe("second")
    expect(h.controller.get(SID)?.status).toBe("active")
  })
})

describe("command input notices", () => {
  test("an invalid loop count is quoted, sanitized and capped", () => {
    const h = harness()
    h.controller.noteInvalidLoopCount(SID, "abc")
    expect(h.notices.at(-1)?.title).toBe("Loop count ignored")
    expect(h.notices.at(-1)?.message).toBe('"abc" is not a valid loop count (an integer from 1 to 1000); using the default limit of 5.')
  })

  test("an empty loop count suffix says nothing was provided", () => {
    const h = harness()
    h.controller.noteInvalidLoopCount(SID, "")
    expect(h.notices.at(-1)?.message).toContain("nothing was provided after `/loop-` or `/loop=`")
  })

  test("non-printable and astral characters become one '?', and a long suffix is capped", () => {
    const h = harness()
    h.controller.noteInvalidLoopCount(SID, "a\n😀b")
    expect(h.notices.at(-1)?.message).toContain('"a??b" is not a valid loop count')
    h.controller.noteInvalidLoopCount(SID, "x".repeat(40))
    expect(h.notices.at(-1)?.message).toContain(`"${"x".repeat(32)}..." is not a valid loop count`)
  })

  test("an over-long condition is refused with its exact length and the limit", () => {
    const h = harness()
    h.controller.noteConditionTooLong(SID, 2100, 2000)
    expect(h.notices.at(-1)?.title).toBe("Loop not set")
    expect(h.notices.at(-1)?.level).toBe("error")
    expect(h.notices.at(-1)?.message).toBe("Goal condition is 2100 characters; the limit is 2000.")
  })
})

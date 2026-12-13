import { beforeEach, describe, expect, test } from "bun:test"
import type { BackgroundWork, EvaluationResult } from "../../src/runtime/ports.ts"
import { SID, flush, harness, met, notMet } from "./controller-harness.ts"

describe("GoalController", () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    h = harness()
  })

  test("background work defers evaluation and arms check-ins with backoff", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    expect(h.requests).toHaveLength(0)
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    await h.clock.advance(29 * 60_000)
    expect(h.calls.synthetic).toHaveLength(0)
    await h.clock.advance(60_000)
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.calls.synthetic[0].text).toContain("1 subagent")
    // The check-in turn ends with work still running: next check-in after 2x the interval.
    await h.turn(0)
    await h.clock.advance(59 * 60_000)
    expect(h.calls.synthetic).toHaveLength(1)
    await h.clock.advance(60_000)
    expect(h.calls.synthetic).toHaveLength(2)
    // Background finished: the next turn is evaluated, carrying earlier tool use.
    h.setWork({ subagents: 0, shells: 0 })
    h.verdicts.push(notMet())
    await h.turn(0)
    expect(h.requests).toHaveLength(1)
    expect(h.controller.get(SID)?.stall).toBe(0)
  })

  test("a beyond-timer-range checkinMinutes clamps to the maximum timer delay instead of firing at once", async () => {
    h = harness({ checkinMinutes: 100_000 }) // 6e9ms at factor 1 — past the 2^31-1ms timer maximum
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    await h.clock.advance(60_000)
    expect(h.calls.synthetic).toHaveLength(0)
    await h.clock.advance(2_147_483_647)
    expect(h.calls.synthetic).toHaveLength(1)
  })

  test("a check-in armed during a background deferral does not wake the parent while the judge is still running", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn() // deferred on the subagent; the first check-in is armed
    expect(h.calls.synthetic).toHaveLength(0)

    // Background work drains and a slow judge starts. The check-in from the deferral must be disarmed so it
    // cannot fire mid-evaluation and wake the parent before the verdict and its continuation land.
    h.setWork({ subagents: 0, shells: 0 })
    let deliver!: (result: EvaluationResult) => void
    const gated = new Promise<EvaluationResult>((resolve) => { deliver = resolve })
    h.verdicts.push(() => gated)
    const drained = h.controller.onBackgroundDrained()
    await flush()
    expect(h.controller.snapshot(SID)?.evaluating).toBeTrue()

    // The old check-in's due time arrives while the judge has not delivered its verdict.
    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.notices.some((n) => n.kind === "checkin")).toBeFalse()

    // The verdict lands: its continuation is the one and only wake.
    deliver(notMet("still failing"))
    await drained
    await flush()
    expect(h.requests).toHaveLength(1)
    expect(h.calls.synthetic).toHaveLength(1)
  })

  test("an arm-time planner suspends a leftover check-in until planning completes", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn() // deferred on the subagent; the first check-in is armed
    expect(h.clock.pending).toBe(1)

    // A fresh /goal distils its condition in a planner child before arm() replaces the record. The old
    // check-in must not wake the parent while that planner is still running.
    h.controller.showPlanning(SID, "raw objective")
    expect(h.clock.pending).toBe(0)
    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.notices.some((n) => n.kind === "checkin")).toBeFalse()

    // No replacement was armed (the plan failed): the still-live wait gets a fresh check-in back.
    h.controller.endPlanning(SID)
    expect(h.clock.pending).toBe(1)
    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.notices.some((n) => n.kind === "checkin")).toBeTrue()
  })

  test("a check-in armed mid-plan still waits for the arm-time planner", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    h.controller.showPlanning(SID, "raw objective")
    // A turn event that lands during the planning window can re-arm the check-in after showPlanning cleared it.
    await h.turn()
    expect(h.clock.pending).toBe(1)

    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.notices.some((n) => n.kind === "checkin")).toBeFalse()

    h.controller.endPlanning(SID)
    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(1)
  })

  test("a check-in resolving after the planning window opened does not steer the parent with the old goal", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    expect(h.clock.pending).toBe(1)

    // The timer fires and checkin() is waiting on the busy check when a fresh /goal opens the planning window.
    let releaseBusy!: (work: BackgroundWork) => void
    h.setBusyFn(() => new Promise<BackgroundWork>((resolve) => { releaseBusy = resolve }))
    await h.clock.advance(30 * 60_000)
    h.controller.showPlanning(SID, "raw objective")
    releaseBusy({ subagents: 1, shells: 0 })
    h.setBusyFn(undefined)
    await flush()

    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.notices.some((n) => n.kind === "checkin")).toBeFalse()
    // The check was pushed out, not lost: once planning fails the old wait keeps its schedule.
    h.controller.endPlanning(SID)
    expect(h.clock.pending).toBe(1)
    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(1)
  })

  test("a deferred goal flips to active on session heartbeats and back to waiting when the session goes quiet — instantly, with no clock tick", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn() // turn ends with the subagent still busy: deferral set, pill waiting
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    expect(h.changes.at(-1)?.waiting).toBeTrue()

    // A new user turn / synthetic continuation starts: the main session is working again. The indicator
    // flips to active ON THIS EVENT — no clock advance, no evaluation, no background drain.
    const before = h.changes.length
    h.controller.onExecutionStarted(SID)
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
    expect(h.changes.length).toBe(before + 1)
    expect(h.changes.at(-1)?.waiting).toBeFalse()
    // The deferral is untouched: evaluation is still held back and the persisted twin is still there.
    expect(h.requests).toHaveLength(0)
    expect(typeof h.controller.get(SID)?.waitingSince).toBe("number")

    // Many tool calls are many heartbeats but only one paint flip — no changed-event spam per call.
    h.controller.onToolCalled(SID)
    h.controller.onToolCalled(SID)
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
    expect(h.changes.length).toBe(before + 1)

    // The turn ends with the subagent still busy: the pill flips straight back to waiting on this event.
    await h.controller.onExecutionSucceeded(SID)
    await flush()
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    expect(h.changes.at(-1)?.waiting).toBeTrue()
    expect(h.requests).toHaveLength(0)
  })

  test("a tool call alone flips a deferred pill to active even when the execution-start event was missed", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    const before = h.changes.length
    // No execution-started event — simulate a restart/reconnect that swallowed it. The tool event is still
    // a heartbeat proving the main session is active, so the pill must not stay stuck on `waiting`.
    h.controller.onToolCalled(SID)
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
    expect(h.changes.at(-1)?.waiting).toBeFalse()
    expect(h.changes.length).toBe(before + 1)
  })

  test("retries evaluation when the busy check errors instead of skipping permanently", async () => {
    await h.set()
    h.setBusyError(new Error("busy check failed"))
    await h.turn()
    expect(h.requests).toHaveLength(0)
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    expect(h.notices.some((n) => n.kind === "retry" && n.message.includes("Could not check background work state"))).toBeTrue()

    h.setBusyError(undefined)
    h.verdicts.push(notMet("recovered"))
    await h.clock.advance(15_000)
    expect(h.requests).toHaveLength(1)
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
  })

  test("a met verdict defers while subagents are still running at evaluation time", async () => {
    await h.set()
    // The turn-end busy check sees no work; the two subagents become visible only when evaluation starts.
    let checks = 0
    h.setBusyFn(async () => (++checks === 1 ? { subagents: 0, shells: 0 } : { subagents: 2, shells: 0 }))
    h.verdicts.push(met("reports are still in"))
    await h.turn()
    expect(h.requests).toHaveLength(0)
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    expect(h.notices.some((n) => n.kind === "achieved")).toBeFalse()

    // Once they drain, the same turn is evaluated and the verdict can land.
    h.setBusyFn(undefined)
    h.setWork({ subagents: 0, shells: 0 })
    await h.controller.onBackgroundDrained()
    await flush()
    expect(h.requests).toHaveLength(1)
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

  test("concurrent background-drain triggers coalesce into a single busy sweep", async () => {
    await h.set()
    let checks = 0
    h.setBusyFn(async () => { checks++; return { subagents: 2, shells: 0 } })
    h.verdicts.push(met("still in"))
    await h.turn()
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    const afterTurn = checks

    let release!: (work: BackgroundWork) => void
    h.setBusyFn(() => { checks++; return new Promise<BackgroundWork>((resolve) => { release = resolve }) })
    // A burst of shell/session events used to start one full scan + busy check each.
    const drains = Array.from({ length: 50 }, () => h.controller.onBackgroundDrained())
    expect(checks - afterTurn).toBe(1)

    h.verdicts.push(met("drained"))
    h.setBusyFn(async () => { checks++; return { subagents: 0, shells: 0 } })
    release({ subagents: 0, shells: 0 })
    await Promise.all(drains)
    await flush()
    // One sweep: no extra busy checks from the 49 duplicate triggers. evaluate() adds one final check.
    expect(checks - afterTurn).toBe(2)
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

  test("an exhausted busy-check retry cannot settle a goal whose subagents are still running", async () => {
    await h.set()
    h.setWork({ subagents: 2, shells: 0 })
    h.setBusyError(new Error("busy check failed"))
    await h.turn()
    expect(h.requests).toHaveLength(0)
    for (const ms of [15_000, 60_000, 240_000, 300_000, 300_000]) await h.clock.advance(ms)
    // The fallback evaluates without a busy check; make the check readable again while work is still active.
    h.setBusyError(undefined)
    await h.clock.advance(300_000)
    expect(h.requests).toHaveLength(0)
    expect(h.controller.get(SID)?.status).toBe("active")
  })

  test("an exhausted busy-check ladder waits for the next event instead of restarting", async () => {
    await h.set()
    h.setWork({ subagents: 2, shells: 0 })
    let checks = 0
    h.setBusyFn(async () => {
      checks++
      throw new Error("busy check failed")
    })
    await h.turn()
    // Walk the bounded ladder (15s, 60s, 240s, 300s, 300s) into the fallback evaluation.
    for (const ms of [15_000, 60_000, 240_000, 300_000, 300_000]) await h.clock.advance(ms)
    const afterFallback = checks
    // The fallback's own busy check failed too: the ladder must not restart on a timer.
    await h.clock.advance(15_000)
    expect(checks).toBe(afterFallback)

    // A real event re-probes, and the goal recovers once the busy port answers again.
    h.setBusyFn(undefined)
    h.setWork({ subagents: 0, shells: 0 })
    h.verdicts.push(met("drained"))
    await h.controller.onBackgroundDrained()
    await flush()
    expect(h.requests).toHaveLength(1)
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

  test("a busy retry whose goal is cleared mid-probe is dropped as stale, never dispatched", async () => {
    const warns: Array<{ message: string; extra?: unknown }> = []
    h = harness({ log: { info() {}, warn: (message: string, extra?: unknown) => void warns.push({ message, extra }), error() {} } })
    await h.set()
    h.setWork({ subagents: 2, shells: 0 })
    h.setBusyError(new Error("busy check failed"))
    await h.turn() // the busy check fails; the bounded retry is armed
    expect(h.clock.pending).toBe(1)

    // The goal disappears while the retry's busy probe is in flight: the probe's answer is about a
    // goal that no longer exists, so the retry must drop it instead of judging a stale record.
    h.setBusyError(undefined)
    h.setBusyFn(async () => {
      h.controller.clear(SID)
      return { subagents: 0, shells: 0 }
    })
    await h.clock.advance(15_000)
    expect(warns.some((w) => w.message === "goal evaluation step dropped as stale" && JSON.stringify(w.extra).includes("busy-check retry"))).toBeTrue()
    expect(h.requests).toHaveLength(0)
    expect(h.calls.synthetic).toHaveLength(0)
  })

  test("a check-in whose busy check fails is logged and retried instead of dispatching with stale counts", async () => {
    // The check-in busy probe was the one busy() call site that folded a rejection to its previous
    // snapshot silently: the parent got a check-in claiming that (possibly drained) work was still
    // running, and the failure left no trace. Unknown must retry like every other busy probe.
    const warns: Array<{ message: string; extra?: unknown }> = []
    const log = {
      info() {},
      warn(message: string, extra?: unknown) {
        warns.push({ message, extra })
      },
      error() {},
    }
    h = harness({ log })
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn() // deferred on the subagent; the first check-in is armed for 30 minutes out

    h.setBusyError(new Error("busy check failed"))
    await h.clock.advance(30 * 60_000) // the check-in fires and its busy probe rejects

    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.notices.some((n) => n.kind === "checkin")).toBeFalse()
    expect(h.controller.get(SID)?.checkins).toBe(0)
    expect(warns.some((e) => e.message === "goal busy check failed; will retry" && JSON.stringify(e.extra).includes("busy check failed"))).toBeTrue()
    expect(h.clock.pending).toBe(1) // the bounded busy retry is armed, not a dispatched check-in

    // Recovery: the retry re-reads the still-running work and re-arms a real check-in.
    h.setBusyError(undefined)
    await h.clock.advance(15_000)
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.clock.pending).toBe(1)
    await h.clock.advance(30 * 60_000)
    expect(h.calls.synthetic).toHaveLength(1)
    expect(h.calls.synthetic[0].text).toContain("1 subagent")
    expect(h.controller.get(SID)?.checkins).toBe(1)
  })
  test("an event landing during the acceptance busy check preserves the turn's tools and re-defers", async () => {
    const warns: Array<{ message: string; extra?: unknown }> = []
    h = harness({ log: { info() {}, warn: (message: string, extra?: unknown) => void warns.push({ message, extra }), error() {} } })
    await h.set()
    let checks = 0
    h.setBusyFn(async () => {
      // The turn-end check passes; the re-check at the acceptance boundary races a wake that starts a new turn.
      if (++checks === 2) h.controller.onExecutionStarted(SID)
      return { subagents: 0, shells: 0 }
    })
    await h.turn(2)

    // The gated turn is dropped, but its tool work is not: it is carried into a re-deferred retry.
    expect(h.requests).toHaveLength(0)
    expect(typeof h.controller.get(SID)?.waitingSince).toBe("number")
    expect(h.clock.pending).toBe(1)
    expect(warns.some((w) => w.message === "goal evaluation step dropped as stale" && JSON.stringify(w.extra).includes("before evaluation busy check"))).toBeTrue()
  })

  // --- bounded self-healing timers ----------------------------------------------------------
  // Both timers re-enter evaluation after the turn is over. They are the only thing between a
  // timing abstention or a superseded turn and a goal stranded until the user prompts again, so
  // each is pinned: armed, bounded, cancelled by newer evidence, and actually firing.

  test("an evidence abstention re-reads the finished turn on the bounded retry", async () => {
    await h.set()
    h.verdicts.push({ verdict: "not_met", reason: "deferred: no fresh evidence", abstain: "no-fresh-evidence" })
    await h.turn()
    expect(h.requests).toHaveLength(1)
    expect(h.clock.pending).toBe(1) // the short re-read is armed, no continuation dispatched

    h.verdicts.push(met("late reply landed"))
    await h.clock.advance(1_500)
    expect(h.requests).toHaveLength(2)
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

  test("the abstention re-read is bounded and a new turn restarts the budget", async () => {
    await h.set()
    // Exactly the budget's worth: the turn plus MAX_ABSTENTION_RETRIES re-reads.
    for (let queued = 0; queued < 5; queued++) h.verdicts.push({ verdict: "not_met", reason: "deferred", abstain: "no-fresh-evidence" })
    await h.turn()
    for (let step = 0; step < 4; step++) await h.clock.advance(1_500)
    expect(h.requests).toHaveLength(5)
    expect(h.clock.pending).toBe(0) // exhausted: no timer restarts the re-read
    await h.clock.advance(60_000)
    expect(h.requests).toHaveLength(5)

    // A new turn is new evidence: it restarts the budget instead of inheriting the exhausted count.
    h.verdicts.push(met("fresh turn"))
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

  test("a permanent abstention never arms the re-read timer", async () => {
    await h.set()
    h.verdicts.push({ verdict: "not_met", reason: "deferred: empty", abstain: "empty-condition" })
    await h.turn()
    expect(h.clock.pending).toBe(0)
    h.verdicts.push({ verdict: "not_met", reason: "deferred: nested", abstain: "nested-headless" })
    await h.turn()
    expect(h.clock.pending).toBe(0)
    expect(h.requests).toHaveLength(2)
  })

  test("a new execution cancels a pending abstention re-read", async () => {
    await h.set()
    h.verdicts.push({ verdict: "not_met", reason: "deferred", abstain: "no-fresh-evidence" })
    await h.turn()
    expect(h.clock.pending).toBe(1)

    h.verdicts.push(met("answered"))
    await h.turn()
    expect(h.clock.pending).toBe(0) // superseded: the stale re-read must not judge again
    await h.clock.advance(60_000)
    expect(h.requests).toHaveLength(2)
  })

  test("a stale acceptance check hands the preserved turn to one recovery pass", async () => {
    await h.set()
    let checks = 0
    h.setBusyFn(async () => {
      checks++
      if (checks === 2) {
        // Supersede the in-flight acceptance check like a shutdown interrupt: the epoch moves on,
        // the goal stays active, and the running mark is cleared.
        await h.controller.onExecutionInterrupted(SID, "shutdown")
      }
      return { subagents: 0, shells: 0 }
    })
    await h.turn(2)

    // The turn is dropped as stale, but its tool work survives into an armed recovery pass.
    expect(h.requests).toHaveLength(0)
    expect(h.clock.pending).toBe(1)
    h.verdicts.push(met("recovered"))
    await h.clock.advance(15_000)
    expect(h.requests).toHaveLength(1)
    expect(h.controller.get(SID)?.status).toBe("achieved")
  })

})

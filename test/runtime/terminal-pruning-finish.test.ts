import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import { MAX_TERMINAL_RECORD_ENTRIES } from "../../src/core/foundation/types.ts"
import type { GoalRecord, GoalStatus } from "../../src/core/foundation/types.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import type { StoragePort } from "../../src/runtime/ports.ts"
import { EvaluationTimeoutError } from "../../src/runtime/evaluator.ts"
import { GoalStore } from "../../src/runtime/store.ts"
import { SID, DIR, FakeClock, flush, MemoryStorage, harness, met, notMet } from "./controller-harness.ts"

describe("terminal record pruning after finish (opportunistic)", () => {
  const NOW = 2_000_000_000_000
  const DAY = 24 * 60 * 60 * 1000
  let seq = 10_000
  const terminalRecord = (status: GoalStatus, endedAt?: number): GoalRecord => ({
    version: 1,
    id: `goal_opp_${++seq}`,
    sessionID: `ses_opp_${seq}`,
    directory: DIR,
    condition: "done thing",
    status,
    setAt: (endedAt ?? NOW) - 2 * DAY,
    startedAt: (endedAt ?? NOW) - 2 * DAY,
    ...(endedAt !== undefined ? { endedAt } : {}),
    turns: 3,
    stall: 0,
    retries: 0,
    checkins: 0,
    baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    history: [],
  })
  const seedTerminal = async (storage: MemoryStorage, records: GoalRecord[]) => {
    for (const r of records) await storage.set(`goal/v1/${r.sessionID}`, structuredClone(r))
  }

  test("finish() prunes aged terminal records opportunistically, without a restart", async () => {
    const logs: Array<{ level: string; message: string; extra?: { scanned?: number; pruned?: number; droppedAged?: number } }> = []
    const capturingLog = {
      info: (message: string, extra?: { scanned?: number; pruned?: number; droppedAged?: number }) => void logs.push({ level: "info", message, extra }),
      warn: () => {},
      error: () => {},
    }
    const storage = new MemoryStorage()
    await seedTerminal(storage, [
      terminalRecord("achieved", NOW - 40 * DAY),
      terminalRecord("failed", NOW - 90 * DAY),
      terminalRecord("cleared", NOW - 2 * DAY),
    ])
    const h = harness({ log: capturingLog }, storage)
    h.clock.t = NOW
    await h.set("active thing")
    h.verdicts.push(met())
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("achieved")
    await h.controller.dispose()
    const survivors = [...storage.data.keys()].filter((k) => k.startsWith("goal/v1/ses_opp_"))
    expect(survivors).toHaveLength(1) // only the fresh seeded record survives; both aged ones are pruned
    expect(storage.data.has("goal/v1/ses_1")).toBe(true) // the just-finished record survives (it is the newest)
    const report = logs.find((l) => l.message === "terminal goal records at plugin storage")
    expect(report?.extra).toMatchObject({ scanned: 4, pruned: 2, droppedAged: 2, droppedBeyondCap: 0 })
  })

  test("the finish path drops the oldest fresh records beyond the count cap, newest survive", async () => {
    const logs: Array<{ level: string; message: string; extra?: { pruned?: number; droppedBeyondCap?: number; droppedAged?: number } }> = []
    const capturingLog = {
      info: (message: string, extra?: { pruned?: number; droppedBeyondCap?: number; droppedAged?: number }) => void logs.push({ level: "info", message, extra }),
      warn: () => {},
      error: () => {},
    }
    const storage = new MemoryStorage()
    const records = Array.from({ length: MAX_TERMINAL_RECORD_ENTRIES + 4 }, (_, i) => terminalRecord("achieved", NOW - i * 60_000))
    await seedTerminal(storage, records)
    const h = harness({ log: capturingLog }, storage)
    h.clock.t = NOW
    await h.set("active thing")
    h.verdicts.push(met())
    await h.turn()
    await h.controller.dispose()
    const survivors = [...storage.data.keys()].filter((k) => k.startsWith("goal/v1/"))
    expect(survivors).toHaveLength(MAX_TERMINAL_RECORD_ENTRIES)
    expect(storage.data.has(`goal/v1/${records.at(-1)!.sessionID}`)).toBe(false) // oldest fresh seeded record dropped
    expect(storage.data.has(`goal/v1/${records[0]!.sessionID}`)).toBe(true) // newest seeded record kept
    expect(storage.data.has("goal/v1/ses_1")).toBe(true) // just-finished record kept
    const report = logs.find((l) => l.message === "terminal goal records at plugin storage")
    expect(report?.extra).toMatchObject({ pruned: 5, droppedBeyondCap: 5, droppedAged: 0 })
  })

  test("the finish path never prunes live records", async () => {
    const storage = new MemoryStorage()
    const ancientLive = { ...terminalRecord("active", NOW - 400 * DAY), endedAt: undefined } as GoalRecord
    delete (ancientLive as { endedAt?: number }).endedAt
    const agedTerminal = terminalRecord("achieved", NOW - 400 * DAY)
    await seedTerminal(storage, [ancientLive, agedTerminal])
    const h = harness({}, storage)
    h.clock.t = NOW
    await h.set("active thing")
    h.verdicts.push(met())
    await h.turn()
    await h.controller.dispose()
    expect(storage.data.has(`goal/v1/${ancientLive.sessionID}`)).toBe(true) // live record untouched however old
    expect(storage.data.has(`goal/v1/${agedTerminal.sessionID}`)).toBe(false) // the aged terminal record pruned
  })

  test("a prune failure never breaks the finish path", async () => {
    const logs: Array<{ level: string; message: string; extra?: unknown }> = []
    const capturingLog = {
      info: () => {},
      warn: (message: string, extra?: unknown) => void logs.push({ level: "warn", message, extra }),
      error: () => {},
    }
    const storage = new MemoryStorage()
    const aged = terminalRecord("achieved", NOW - 400 * DAY)
    await seedTerminal(storage, [aged])
    const h = harness({ log: capturingLog }, storage)
    h.clock.t = NOW
    ;(h.storage as { scan: StoragePort["scan"] }).scan = async () => {
      throw new Error("storage boom")
    }
    await h.set("active thing")
    h.verdicts.push(met())
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("achieved") // finish landed despite the prune blowing up
    await h.controller.dispose()
    const warn = logs.find((l) => l.message === "terminal goal record prune failed")
    expect(warn).toBeDefined()
    expect(storage.data.has(`goal/v1/${aged.sessionID}`)).toBe(true) // nothing was removed
  })

  test("an unstamped terminal record is kept, and a probe-mode store removes nothing", async () => {
    const storage = new MemoryStorage()
    const unstamped = terminalRecord("achieved") // endedAt absent: age can never be judged
    delete (unstamped as { startedAt?: number }).startedAt
    await seedTerminal(storage, [unstamped])
    const logs: Array<{ level: string; message: string; extra?: { unstampedKept?: number; pruned?: number; readOnly?: boolean } }> = []
    const capturingLog = {
      info: (message: string, extra?: { unstampedKept?: number; pruned?: number; readOnly?: boolean }) => void logs.push({ level: "info", message, extra }),
      warn: () => {},
      error: () => {},
    }
    const probeStore = new GoalStore(storage, () => {}, { readOnly: true })
    const probe = new GoalController({
      config: resolveConfig({}),
      directory: DIR,
      commit: { required: false, branch: "dev", reason: "test" },
      clock: new (class extends FakeClock {})(),
      store: probeStore,
      log: capturingLog,
      newId: () => "goal_probe_prune",
      session: {
        prompt: async () => {},
        synthetic: async () => {},
        usage: async () => ({ cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }),
        compact: async () => {},
      },
      evaluator: { evaluate: async () => ({ verdict: "met" as const, reason: "done" }) },
      background: { busy: async () => ({ subagents: 0, shells: 0 }) },
      emitter: { changed: () => {}, notice: () => {} },
    })
    await probe.command({ sessionID: SID, text: "active thing", delivery: "steer" })
    probe.onExecutionStarted(SID)
    await probe.onExecutionSucceeded(SID)
    await probe.dispose()
    expect(storage.data.has(`goal/v1/${unstamped.sessionID}`)).toBe(true) // removed nothing
    const report = logs.find((l) => l.message === "terminal goal records at plugin storage")
    expect(report?.extra).toMatchObject({ scanned: 1, pruned: 0, readOnly: true, unstampedKept: 1 })
  })

  test("the finish path prunes foreign-directory terminal records too (unified with restore scope)", async () => {
    const logs: Array<{ level: string; message: string; extra?: { scanned?: number; pruned?: number; directories?: number } }> = []
    const capturingLog = {
      info: (message: string, extra?: { scanned?: number; pruned?: number; directories?: number }) => void logs.push({ level: "info", message, extra }),
      warn: () => {},
      error: () => {},
    }
    const storage = new MemoryStorage()
    const foreignAged = { ...terminalRecord("achieved", NOW - 400 * DAY), directory: "C:/work/elsewhere" }
    const foreignLive = { ...terminalRecord("paused", NOW - 400 * DAY), directory: "C:/work/elsewhere" }
    delete (foreignLive as { endedAt?: number }).endedAt
    const foreignFresh = { ...terminalRecord("cleared", NOW - 2 * DAY), directory: "C:/work/elsewhere" }
    await seedTerminal(storage, [foreignAged, foreignLive, foreignFresh])
    const h = harness({ log: capturingLog }, storage)
    h.clock.t = NOW
    await h.set("active thing")
    h.verdicts.push(met())
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("achieved")
    await h.controller.dispose()
    expect(storage.data.has(`goal/v1/${foreignAged.sessionID}`)).toBe(false) // aged foreign terminal record pruned at finish time
    expect(storage.data.has(`goal/v1/${foreignLive.sessionID}`)).toBe(true) // foreign live record never pruned
    expect(storage.data.has(`goal/v1/${foreignFresh.sessionID}`)).toBe(true) // foreign fresh record kept
    const report = logs.find((l) => l.message === "terminal goal records at plugin storage")
    expect(report?.extra).toMatchObject({ pruned: 1, droppedAged: 1, directories: 2 })
  })

  describe("staleness, straggler ordering, and recovery regressions", () => {
    test("busy-check failure preserves carried tool work and recovers evaluation", async () => {
      const h = harness()
      await h.set()
      h.controller.onExecutionStarted(SID)
      h.controller.onToolCalled(SID)
      h.controller.onToolCalled(SID)
      h.setBusyError(new Error("busy check failed"))
      await h.controller.onExecutionSucceeded(SID)
      await flush()
      expect(h.requests).toHaveLength(0)
      expect(h.controller.snapshot(SID)?.waiting).toBeTrue()

      h.setBusyError(undefined)
      h.verdicts.push(notMet())
      await h.clock.advance(15_000)
      expect(h.requests).toHaveLength(1)
      expect(h.controller.get(SID)?.stall).toBe(0)
      expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
    })

    test("straggler succeeded while awaiting retry execution is dropped, then real retry execution is evaluated", async () => {
      const h = harness()
      await h.set()
      // Fail the turn so a retry continuation is scheduled.
      h.controller.onExecutionStarted(SID)
      h.controller.onToolCalled(SID)
      h.controller.onExecutionFailed(SID, { message: "socket hang up" })
      await flush()
      expect(h.controller.snapshot(SID)?.queued).toBeFalse() // retry dispatch not yet sent

      // Retry continuation dispatches now and marks the session awaiting execution.
      await h.clock.advance(15_000)
      expect(h.controller.snapshot(SID)?.queued).toBeTrue()
      expect(h.calls.synthetic).toHaveLength(1)

      // A stale succeeded delivered before the retry execution starts must be dropped.
      h.verdicts.push(notMet("spurious"))
      await h.controller.onExecutionSucceeded(SID)
      await flush()
      expect(h.requests).toHaveLength(0)
      expect(h.controller.get(SID)?.turns).toBe(0)

      // The retry execution starts and completes normally; it must be evaluated.
      h.controller.onExecutionStarted(SID)
      h.controller.onToolCalled(SID)
      h.verdicts[0] = notMet("real")
      await h.controller.onExecutionSucceeded(SID)
      await flush()
      expect(h.requests).toHaveLength(1)
      expect(h.controller.get(SID)?.turns).toBe(1)
      expect(h.controller.snapshot(SID)?.queued).toBeTrue() // continuation after not_met queued
    })

    test("a straggler succeeded while awaiting a continuation still clears the heartbeat paint", async () => {
      const h = harness()
      await h.set()
      h.setWork({ subagents: 1, shells: 0 })
      await h.turn()
      expect(h.controller.snapshot(SID)?.waiting).toBeTrue()

      // An idle check-in dispatches a continuation while the background deferral is still pending.
      await h.clock.advance(30 * 60_000)
      expect(h.calls.synthetic).toHaveLength(1)
      expect(h.controller.snapshot(SID)?.waiting).toBeTrue()

      // The continuation's execution-started is swallowed (restart/reconnect). A tool call and the
      // succeeded still arrive: the succeeded is dropped as a straggler, but the execution ended, so the
      // pill must flip straight back to waiting instead of sticking on active forever.
      h.controller.onToolCalled(SID)
      expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
      const before = h.changes.length
      await h.controller.onExecutionSucceeded(SID)
      await flush()
      expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
      expect(h.changes.at(-1)?.waiting).toBeTrue()
      expect(h.changes.length).toBe(before + 1)
    })

    test("a continuation's own work turn is judged when its execution-started is lost", async () => {
      const h = harness()
      await h.set()
      h.controller.onExecutionStarted(SID)
      h.controller.onToolCalled(SID)
      h.controller.onExecutionFailed(SID, { message: "socket hang up" })
      await flush()
      await h.clock.advance(15_000) // retry steer dispatched; a mark records the tool count at dispatch

      // A straggler from the failed turn still arrives before the retry starts: drop it.
      h.verdicts.push(notMet("spurious"))
      await h.controller.onExecutionSucceeded(SID)
      await flush()
      expect(h.requests).toHaveLength(0)

      // The retry's work runs, but its execution.started is lost. New tools after the dispatch prove this is the
      // continuation's own succeeded, so it must be evaluated instead of dropped as a straggler.
      h.controller.onToolCalled(SID)
      h.verdicts[0] = notMet("real")
      await h.controller.onExecutionSucceeded(SID)
      await flush()
      expect(h.requests).toHaveLength(1)
      expect(h.controller.get(SID)?.turns).toBe(1)
    })

    test("evaluator timeout/failure retries with bounded backoff and keeps snapshots non-stuck", async () => {
      const h = harness()
      await h.set("the sky is blue")
      h.verdicts.push(new EvaluationTimeoutError("evaluator timed out after 120s (attempt 1/3)"))
      h.controller.onExecutionStarted(SID)
      await h.controller.onExecutionSucceeded(SID)
      await flush()
      expect(h.controller.get(SID)?.status).toBe("active")
      expect(h.controller.get(SID)?.retries).toBe(1)
      expect(h.controller.snapshot(SID)?.evaluating).toBeFalse()
      expect(h.controller.snapshot(SID)?.queued).toBeFalse()
      expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
      expect(h.notices.at(-1)?.message).toContain("retrying in 10s")

      h.verdicts.push(new EvaluationTimeoutError("evaluator timed out after 120s (attempt 2/3)"))
      await h.clock.advance(10_000)
      expect(h.controller.get(SID)?.retries).toBe(2)
      expect(h.notices.at(-1)?.message).toContain("retrying in 30s")

      h.verdicts.push(met("recovered"))
      await h.clock.advance(30_000)
      expect(h.controller.get(SID)?.status).toBe("achieved")
      expect(h.controller.snapshot(SID)?.evaluating).toBeFalse()
    })
  })

})

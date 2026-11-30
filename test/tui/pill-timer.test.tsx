/**
 * Pins the ambient pill's time-tracking contract:
 *
 *  1. The elapsed timer anchors to the goal record's ORIGINAL `startedAt`. A re-arm must never move
 *     it, and neither may a restore after a restart while the record is still live.
 *  2. The TUI intake is keyed per session everywhere: one session's goal activity (an arm, a
 *     terminal transition, a stale re-pull) cannot disturb, overlap or bleed into another session's
 *     pill, cache entry or acknowledgment state.
 *
 * Evidence layers: controller-level tests pin the record semantics; pure intake tests pin the cache;
 * the tail of the file headless-renders the pill line for two sessions side by side (and across a
 * verdict boundary) and asserts on the captured character grid.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { CommitPolicy, GoalSnapshot, Notice, UsageSnapshot } from "../../src/core/foundation/types.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import type { BackgroundWork, Clock, EvaluationRequest, EvaluationResult, StoragePort } from "../../src/runtime/ports.ts"
import { GoalStore } from "../../src/runtime/store.ts"
import { applySnapshot, bumpReceivedAt, type GoalSnapshotCacheEntry } from "../../src/core/telemetry/entries.ts"
import { pillModel, staleUnprovenSessionIDs, staleRecentlyTerminalSessionIDs } from "../../src/core/ui/hud.ts"

// ------------------------------------------------------------- clock + storage doubles

class FakeClock implements Clock {
  t = 1_000_000
  private timers = new Map<number, { at: number; fn: () => void }>()
  private next = 1
  now = () => this.t
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++
    this.timers.set(id, { at: this.t + ms, fn })
    return id
  }
  clearTimeout = (id: unknown) => void this.timers.delete(id as number)
  async advance(ms: number) {
    this.t += ms
    for (const [id, timer] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at > this.t) continue
      this.timers.delete(id)
      timer.fn()
    }
    await flush()
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

class MemoryStorage implements StoragePort {
  data = new Map<string, unknown>()
  get = async (key: string) => structuredClone(this.data.get(key))
  set = async (key: string, value: unknown) => void this.data.set(key, structuredClone(value))
  remove = async (key: string) => void this.data.delete(key)
  scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
  })
}

const SES_A = "ses_A"
const SES_B = "ses_B"
const DIR = "C:/work/project"
const met = (reason = "done"): EvaluationResult => ({ verdict: "met", reason })

function harness(storage = new MemoryStorage()) {
  const clock = new FakeClock()
  const verdicts: EvaluationResult[] = []
  const notices: Notice[] = []
  const usageValue: UsageSnapshot | undefined = { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  const commit: CommitPolicy = { required: false, branch: "dev", reason: "test" }
  const controller = new GoalController({
    config: resolveConfig({ learning: { enabled: false } }),
    directory: DIR,
    commit,
    clock,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    newId: (() => {
      let n = 0
      return () => `goal_${++n}`
    })(),
    store: new GoalStore(storage, (e) => {
      throw e
    }),
    session: {
      prompt: async () => {},
      synthetic: async () => {},
      usage: async () => usageValue,
      compact: async () => {},
    },
    evaluator: {
      evaluate: async (_request: EvaluationRequest) => {
        const next = verdicts.shift()
        if (!next) throw new Error("no verdict queued")
        return next
      },
    },
    background: { busy: async (): Promise<BackgroundWork> => ({ subagents: 0, shells: 0 }) },
    emitter: { changed: () => {}, notice: (n) => void notices.push(n) },
    estimateContext: async () => 250_000,
  })
  const turn = async (sessionID: string, tools = 1) => {
    controller.onExecutionStarted(sessionID)
    for (let i = 0; i < tools; i++) controller.onToolCalled(sessionID)
    await controller.onExecutionSucceeded(sessionID)
    await flush()
  }
  return { clock, controller, storage, notices, verdicts, turn }
}

// ------------------------------------------------- 1. timer continuity across arm + restore

describe("pill timer continuity", () => {
  test("a single arm anchors startedAt; elapsed grows across a verdict", async () => {
    const h = harness()
    await h.controller.command({ sessionID: SES_A, text: "objective", delivery: "steer" })
    const origin = h.controller.get(SES_A)!.startedAt
    expect(origin).toBe(h.clock.t)

    await h.clock.advance(10 * 60_000)
    expect(h.controller.snapshot(SES_A)!.elapsedMs).toBe(h.clock.t - origin)

    h.verdicts.push({ verdict: "not_met", reason: "not yet" })
    await h.turn(SES_A, 2)
    expect(h.controller.get(SES_A)!.startedAt).toBe(origin)
    expect(h.controller.snapshot(SES_A)!.elapsedMs).toBe(h.clock.t - origin)
  })

  test("a restore after restart keeps the original startedAt while the goal record is live", async () => {
    const h = harness()
    await h.controller.command({ sessionID: SES_A, text: "objective", delivery: "steer" })
    const origin = h.controller.get(SES_A)!.startedAt
    await h.clock.advance(10 * 60_000)
    h.verdicts.push({ verdict: "not_met", reason: "not yet" })
    await h.turn(SES_A, 3)
    expect(h.controller.get(SES_A)!.startedAt).toBe(origin)
    await h.controller.dispose()

    const h2 = harness(h.storage)
    expect(await h2.controller.restore()).toBe(1)
    const restored = h2.controller.get(SES_A)!
    expect(restored.status).toBe("active")
    expect(restored.startedAt).toBe(origin) // restore re-anchors turns/baseline, never the timer
    await h2.clock.advance(7 * 60_000)
    expect(h2.controller.snapshot(SES_A)!.elapsedMs).toBe(h2.clock.t - origin)
  })
})

// ------------------------------------------------- 2. per-session isolation

describe("per-session isolation", () => {
  test("an arm and a verdict in session A never touch session B's record or snapshot", async () => {
    const h = harness()
    await h.controller.command({ sessionID: SES_A, text: "A objective", delivery: "steer" })
    await h.clock.advance(2 * 60_000)
    await h.controller.command({ sessionID: SES_B, text: "B tests green", delivery: "steer" })
    const bOrigin = h.controller.get(SES_B)!.startedAt
    const bSet = h.controller.get(SES_B)!.setAt

    await h.clock.advance(10 * 60_000)
    h.verdicts.push(met("A done"))
    await h.turn(SES_A, 2)

    const b = h.controller.get(SES_B)!
    expect(b.condition).toBe("B tests green")
    expect(b.startedAt).toBe(bOrigin)
    expect(b.setAt).toBe(bSet)
    expect(b.turns).toBe(0)

    const snapB = h.controller.snapshot(SES_B)!
    expect(snapB.sessionID).toBe(SES_B)
    expect(snapB.elapsedMs).toBe(h.clock.t - bOrigin)
    const snapA = h.controller.snapshot(SES_A)!
    expect(snapA.status).toBe("achieved")
    expect(snapA.elapsedMs).toBe(h.clock.t - h.controller.get(SES_A)!.startedAt)
  })

  test("the entries cache applies one session's snapshot without disturbing another's", () => {
    const base: GoalSnapshotCacheEntry = { goal: null, receivedAt: 1_000 }
    let entries: Readonly<Record<string, GoalSnapshotCacheEntry>> = { [SES_A]: { ...base }, [SES_B]: { ...base, receivedAt: 2_000 } }
    const snapA: GoalSnapshot = {
      version: 1, id: "gA", sessionID: SES_A, directory: DIR, condition: "A", status: "active",
      setAt: 5_000, startedAt: 5_000, turns: 0, stall: 0, retries: 0, checkins: 0,
      baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      history: [], elapsedMs: 60_000, evaluating: false, waiting: false,
    }
    entries = applySnapshot(entries, SES_A, snapA, 10_000, undefined)
    expect(entries[SES_A]!.goal?.id).toBe("gA")
    expect(entries[SES_A]!.receivedAt).toBe(10_000)
    expect(entries[SES_B]!.receivedAt).toBe(2_000) // untouched
    expect(entries[SES_B]!.goal).toBeNull()

    entries = bumpReceivedAt(entries, SES_A, 20_000)
    expect(entries[SES_B]!.receivedAt).toBe(2_000) // still untouched

    // A re-pulled (receivedAt=20_000) so it reads fresh; B (receivedAt=2_000) crossed the cadence — per-session freshness.
    expect(staleUnprovenSessionIDs(entries, 40_000, 30_000)).toEqual([SES_B])
    expect(staleRecentlyTerminalSessionIDs(entries, 40_000)).toEqual([])
  })
})

// ------------------------------------------------- 3. headless frames: two sessions, one verdict boundary

const NOW = 1_800_000_000_000
const baseline = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const goalSnapshot = (sessionID: string, turns: number, startedAt: number): GoalSnapshot => ({
  version: 1, id: `g-${sessionID}`, sessionID, directory: DIR,
  condition: sessionID === SES_A ? "A: migrate the parser" : "B: green tests on main",
  status: "active",
  setAt: startedAt, startedAt,
  turns, stall: 0, retries: 0, checkins: 0, baseline,
  history: Array.from({ length: turns }, (_, i) => ({ turn: i + 1, verdict: "not_met" as const, reason: "not yet", at: startedAt + (i + 1) * 60_000 })),
  elapsedMs: NOW - startedAt,
  evaluating: false, waiting: false,
})

// The pill model takes an already-computed elapsed value. src/tui.tsx's private `elapsedOf` is not
// exported (its idle extrapolation is pinned by the controller tests); reimplementing it here would
// only validate a copy of that arithmetic. These fixtures are live with receivedAt === nowMs, so the
// value handed to pillModel is exactly the record's own elapsedMs.
const pillLine = (g: GoalSnapshot) => pillModel(g, g.elapsedMs, false).text

const renderPills = async (lineA: string, lineB: string): Promise<string> => {
  const node = (): JSX.Element => (
    <box flexDirection="column" width={96}>
      <text>{`ses_A │ ${lineA}`}</text>
      <text>{`ses_B │ ${lineB}`}</text>
    </box>
  )
  const setup = await testRender(node, { width: 96, height: 4 })
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  await setup.renderer.destroy()
  return frame
}

describe("headless pill frames", () => {
  test("two sessions paint independent pills with independent running timers", async () => {
    const a = goalSnapshot(SES_A, 2, NOW - 72 * 60_000) // session A: 72m elapsed
    const b = goalSnapshot(SES_B, 1, NOW - 9 * 60_000)  // session B: 9m elapsed
    const frame = await renderPills(pillLine(a), pillLine(b))
    expect(frame).toContain("ses_A")
    expect(frame).toContain("ses_B")
    expect(frame).toContain("2 turns evaluated")
    expect(frame).toContain("1 turn evaluated")
    expect(frame).toMatch(/1h|72m/)   // A's own clock
    expect(frame).toMatch(/9m/)       // B's own clock
  })

  test("the timer rides across a verdict boundary: the elapsed never resets when a turn lands", async () => {
    const startedAt = NOW - 72 * 60_000
    const before = goalSnapshot(SES_A, 0, startedAt)
    const frameBefore = await renderPills(pillLine(before), pillLine(goalSnapshot(SES_B, 1, NOW - 9 * 60_000)))
    const after = goalSnapshot(SES_A, 1, startedAt)
    const frameAfter = await renderPills(pillLine(after), pillLine(goalSnapshot(SES_B, 1, NOW - 9 * 60_000)))
    const elapsedToken = /1h|72m/
    expect(frameBefore).toMatch(elapsedToken)
    expect(frameAfter).toMatch(elapsedToken) // no reset to 0m/1m after the verdict
    expect(frameAfter).toContain("1 turn evaluated")
    // B's row is byte-identical across the boundary — A's verdict never bled into it.
    const rowB = (f: string) => f.split("\n").find((l) => l.includes("ses_B"))!
    expect(rowB(frameAfter)).toBe(rowB(frameBefore))
  })
})

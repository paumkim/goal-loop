import { describe, expect, test } from "bun:test"
import { MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES } from "../../src/core/foundation/types.ts"
import { flush, MemoryStorage, harness, met } from "./controller-harness.ts"

describe("in-memory terminal-goal retention", () => {
  const NOW = 2_000_000_000_000
  const DAY = 24 * 60 * 60 * 1000

  const finishFresh = async (h: ReturnType<typeof harness>, sid: string) => {
    await h.controller.command({ sessionID: sid, text: `goal for ${sid}`, delivery: "steer" })
    h.verdicts.push(met())
    h.controller.onExecutionStarted(sid)
    h.controller.onToolCalled(sid)
    await h.controller.onExecutionSucceeded(sid)
    await flush()
  }

  test("the in-memory terminal map is bounded by the retention cap, oldest first; live records never evicted; storage untouched", async () => {
    const storage = new MemoryStorage()
    const h = harness({}, storage)
    h.clock.t = NOW
    const total = MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES + 1
    const sids = Array.from({ length: total }, (_, i) => `ses_mem_${i}`)
    for (const sid of sids) {
      await finishFresh(h, sid)
      h.clock.t += DAY
    }
    // live record stays in memory regardless of the cap
    await h.controller.command({ sessionID: "ses_mem_live", text: "live thing", delivery: "steer" })
    expect(h.controller.get("ses_mem_live")?.status).toBe("active")
    // oldest terminal record evicted from memory
    expect(h.controller.get("ses_mem_0")).toBeUndefined()
    // the newest MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES terminal records stay in memory
    for (const sid of sids.slice(1)) expect(h.controller.get(sid)?.status).toBe("achieved")
    expect(h.controller.list().filter((s) => s.status === "achieved")).toHaveLength(MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES)
    // durable storage is the source of truth — the evicted record is still stored, count caps untouched
    expect(sids.every((sid) => storage.data.has(`goal/v1/${sid}`))).toBe(true)
    // peek serves the evicted terminal record from storage (same record, no fabrication)
    const peeked = await h.controller.peekSnapshot("ses_mem_0")
    expect(peeked?.status).toBe("achieved")
    expect(peeked?.turns).toBe(1)
    expect(peeked?.sessionID).toBe("ses_mem_0")
  })

  test("live records are never evicted, even when the terminal cap is exceeded", async () => {
    const storage = new MemoryStorage()
    const h = harness({}, storage)
    h.clock.t = NOW
    await h.controller.command({ sessionID: "ses_live_only", text: "live thing", delivery: "steer" })
    const total = MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES + 5
    for (let i = 0; i < total; i++) {
      await finishFresh(h, `ses_mem_pad_${i}`)
      h.clock.t += DAY
    }
    expect(h.controller.get("ses_live_only")?.status).toBe("active")
    expect(h.controller.list().map((s) => s.sessionID)).toContain("ses_live_only")
    // the live record is also served by peek from memory
    const peeked = await h.controller.peekSnapshot("ses_live_only")
    expect(peeked?.status).toBe("active")
  })

  test("no terminal records are evicted at or below the cap", async () => {
    const storage = new MemoryStorage()
    const h = harness({}, storage)
    h.clock.t = NOW
    const total = MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES
    for (let i = 0; i < total; i++) {
      await finishFresh(h, `ses_mem_under_${i}`)
      h.clock.t += DAY
    }
    for (let i = 0; i < total; i++) expect(h.controller.get(`ses_mem_under_${i}`)?.status).toBe("achieved")
  })
})

describe("peek reads: unknown is not proved absent", () => {
  test("peekSnapshot rejects when the storage load fails, and still answers null for a proved-absent record", async () => {
    const storage = new MemoryStorage()
    const env = harness({}, storage)
    // Proved absent: the get resolves undefined.
    expect(await env.controller.peekSnapshot("ses_none")).toBeNull()
    // Unknown: the get rejects — answering null here told the TUI the goal was gone.
    storage.get = async () => { throw new Error("storage unavailable") }
    await expect(env.controller.peekSnapshot("ses_none")).rejects.toThrow("storage unavailable")
  })

  test("peekList rejects when the storage scan fails instead of answering a proved-empty list", async () => {
    const storage = new MemoryStorage()
    const env = harness({}, storage)
    expect(await env.controller.peekList()).toEqual([])
    storage.scan = async () => { throw new Error("storage unavailable") }
    await expect(env.controller.peekList()).rejects.toThrow("storage unavailable")
  })

  test("hasRecord folds a failed load to false — its only caller fails open on false (keeps the report)", async () => {
    const storage = new MemoryStorage()
    const env = harness({}, storage)
    storage.get = async () => { throw new Error("storage unavailable") }
    await expect(env.controller.hasRecord("ses_none")).resolves.toBe(false)
  })
})

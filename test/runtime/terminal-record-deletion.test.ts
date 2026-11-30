import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import type { GoalRecord, GoalStatus } from "../../src/core/foundation/types.ts"
import { SID, DIR, MemoryStorage, harness, met } from "./controller-harness.ts"

describe("terminal records deleted only after the learning outcome lands", () => {
  const NOW = 2_000_000_000_000
  const DAY = 24 * 60 * 60 * 1000
  let seq = 0
  const terminalRecord = (status: GoalStatus, endedAt?: number): GoalRecord => ({
    version: 1,
    id: `goal_logged_${++seq}`,
    sessionID: `ses_logged_${seq}`,
    directory: DIR,
    condition: "done thing",
    status,
    setAt: (endedAt ?? NOW) - DAY,
    startedAt: (endedAt ?? NOW) - DAY,
    ...(endedAt !== undefined ? { endedAt } : {}),
    turns: 3,
    stall: 0,
    retries: 0,
    checkins: 0,
    baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    history: [],
  })

  test("finish keeps the record for this process; a restore deletes it once the journal holds the outcome", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-logged-delete-"))
    const journal = join(dir, "learnings.jsonl")
    try {
      const storage = new MemoryStorage()
      const options = { learning: { enabled: true, path: journal } }
      const h = harness(options, storage)
      h.clock.t = NOW
      await h.set("active thing")
      h.verdicts.push(met())
      await h.turn()
      expect(h.controller.get(SID)?.status).toBe("achieved")
      await h.controller.dispose()
      const rows = (await readFile(journal, "utf8")).trim().split("\n").map((line) => JSON.parse(line))
      expect(rows.filter((row) => row.kind === "goal_terminal")).toHaveLength(1)
      expect(rows.filter((row) => row.kind === "session_outcome")).toHaveLength(1)
      // The finished record still answers snapshots/spend for this process; deletion happens at restore.
      expect(storage.data.has("goal/v1/ses_1")).toBe(true)
      const next = harness(options, storage)
      next.clock.t = NOW
      expect(await next.controller.restore()).toBe(0)
      expect(storage.data.has("goal/v1/ses_1")).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("a goal whose learning write failed keeps its stored record because the journal has no outcome", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-logged-delete-fail-"))
    const blocker = join(dir, "blocker")
    await Bun.write(blocker, "not a directory")
    try {
      const storage = new MemoryStorage()
      const options = { learning: { enabled: true, path: join(blocker, "learnings.jsonl") } }
      const h = harness(options, storage)
      h.clock.t = NOW
      await h.set("active thing")
      h.verdicts.push(met())
      await h.turn()
      expect(h.controller.get(SID)?.status).toBe("achieved")
      await h.controller.dispose()
      const next = harness(options, storage)
      next.clock.t = NOW
      expect(await next.controller.restore()).toBe(0)
      expect(storage.data.has("goal/v1/ses_1")).toBe(true) // no journal entry, no deletion
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("restore deletes an older logged terminal record but keeps an unlogged one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-logged-restore-"))
    const journal = join(dir, "learnings.jsonl")
    try {
      const logged = terminalRecord("achieved", NOW - DAY)
      const unlogged = terminalRecord("cleared", NOW - DAY)
      const logs: Array<{ message: string; extra?: { droppedLogged?: number } }> = []
      const capturingLog = {
        info: (message: string, extra?: { droppedLogged?: number }) => void logs.push({ message, extra }),
        warn: () => {},
        error: () => {},
      }
      const storage = new MemoryStorage()
      for (const r of [logged, unlogged]) await storage.set(`goal/v1/${r.sessionID}`, structuredClone(r))
      await Bun.write(journal, JSON.stringify({ version: 1, ts: "now", kind: "goal_terminal", sessionID: logged.sessionID, goalID: logged.id, condition: "x", lesson: "done" }) + "\n")
      const h = harness({ learning: { enabled: true, path: journal }, log: capturingLog }, storage)
      h.clock.t = NOW
      expect(await h.controller.restore()).toBe(0)
      expect(storage.data.has(`goal/v1/${logged.sessionID}`)).toBe(false)
      expect(storage.data.has(`goal/v1/${unlogged.sessionID}`)).toBe(true)
      expect(logs.find((l) => l.message === "terminal goal records at plugin storage")?.extra?.droppedLogged).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

/**
 * Operational tests for the queue bridge: the synchronous first dispatch, the heartbeat re-drive that
 * recovers a stalled/queued goal, `/loop clear` really stopping the loop, and duplicate admission
 * collapsing. These exercise the real adapter against a temp queue dir and a fake OpenCode API.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  portableLoopConfig,
  queueStatus,
  resetQueueLoopsForTests,
  startQueueLoop,
  stopQueueLoop,
  tickQueueLoop,
} from "../../src/plugin/goal-loop/queue-adapter.ts"
import type { OpenCode } from "../../packages/loop/src/engine.ts"
import { Q } from "../../packages/loop/src/queue.ts"
import { defaultCliPath, loadConfigFromDir } from "../../packages/loop/src/config.ts"

class FakeAPI implements OpenCode {
  prompts: { session: string; text: string; delivery: string }[] = []
  children: string[] = []
  seq = 0
  createChild() {
    const id = `ses_child_${++this.seq}`
    this.children.push(id)
    return { id }
  }
  prompt(session: string, text: string, delivery: "queue" | "steer") {
    this.prompts.push({ session, text, delivery })
  }
  sessionExists() {
    return true
  }
}

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-adapter-"))
  scratchDirs.push(dir)
  return dir
}

/** An OpenCode API whose parent prompt throws while `failing()` holds; child (planner) prompts always land. */
const flagApi = (failing: () => boolean) => {
  const prompts: { session: string; text: string; delivery: string }[] = []
  const api: OpenCode = {
    createChild: () => ({ id: "ses_child" }),
    prompt(session: string, text: string, delivery: "queue" | "steer") {
      if (failing() && session === "ses_parent") throw new Error("transport down")
      prompts.push({ session, text, delivery })
    },
    sessionExists: () => true,
  }
  return { api, prompts }
}

beforeEach(() => resetQueueLoopsForTests())

describe("queue loop adapter", () => {
  test("start dispatches goal 1 synchronously (heartbeat disabled)", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    const { id, decision } = startQueueLoop({ sessionID: "ses_parent", objective: "ship it", cwd, api, heartbeatMs: 0 })
    expect(decision.action).toBe("work")
    expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(1)
    expect(api.prompts[0]!.text).toContain("WORK GOAL")
    expect(api.prompts[0]!.text).toContain("ship it")
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    expect(Q.activeGoal(q)?.id).toBe(id)
  })

  test("a stale stored cliPath (plugin checkout moved) falls back to this package's launcher", () => {
    const cwd = tmp()
    const dir = join(cwd, ".goal-loop/loop")
    mkdirSync(dir, { recursive: true })
    const writeConfig = (cliPath: string) =>
      writeFileSync(join(dir, "config.json"), JSON.stringify({ parent: "ses_parent", dir, cliPath }))
    writeConfig("/nonexistent/checkout/packages/loop/bin/loop.mjs")
    expect(portableLoopConfig(dir).cliPath).toBe(defaultCliPath())
    // An existing absolute launcher (or a PATH name) is the user's explicit choice and stays.
    const live = join(cwd, "my-loop.mjs")
    writeFileSync(live, "// mine\n")
    writeConfig(live)
    expect(portableLoopConfig(dir).cliPath).toBe(live)
    writeConfig("loop")
    expect(portableLoopConfig(dir).cliPath).toBe("loop")
    // The raw stored config still loads verbatim; portability is the adapter's boundary.
    writeConfig("/nonexistent/checkout/packages/loop/bin/loop.mjs")
    expect(loadConfigFromDir(dir).cliPath).toBe("/nonexistent/checkout/packages/loop/bin/loop.mjs")
  })

  test("the worker's done command is resolvable (absolute launcher + --dir)", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    startQueueLoop({ sessionID: "ses_parent", objective: "g", cwd, api, heartbeatMs: 0 })
    const instruction = api.prompts[0]!.text
    expect(instruction).toContain("packages/loop/bin/loop.mjs")
    expect(instruction).toContain("--dir")
    expect(instruction).toContain(join(cwd, ".goal-loop/loop"))
    expect(instruction).toContain("WORK GOAL [")
  })

  test("a failed first dispatch keeps the goal queued and the heartbeat recovers it", async () => {
    const cwd = tmp()
    let failParent = true
    const prompts: { session: string; text: string; delivery: string }[] = []
    const api: OpenCode = {
      createChild: () => ({ id: "ses_child" }),
      prompt(session: string, text: string, delivery: "queue" | "steer") {
        if (failParent && session === "ses_parent") throw new Error("transport down")
        prompts.push({ session, text, delivery })
      },
      sessionExists: () => true,
    }
    expect(() => startQueueLoop({ sessionID: "ses_parent", objective: "g", cwd, api, heartbeatMs: 10 })).toThrow("transport down")
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    expect(Q.count(q, "queued")).toBe(1)
    expect(Q.count(q, "active")).toBe(0)
    failParent = false
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(Q.count(q, "active")).toBe(1)
    expect(prompts.some((p) => p.session === "ses_parent" && p.text.includes("WORK GOAL"))).toBe(true)
    resetQueueLoopsForTests()
  })

  test("the scheduled heartbeat itself re-ticks a stalled queue", async () => {
    const cwd = tmp()
    const api = new FakeAPI()
    const { id } = startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: 10 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    // Finish goal 1 and leave goal 2 queued; only the timer can move it.
    Q.markDone(q, id, Date.now(), "done")
    Q.addGoal(q, "second", Date.now())
    api.prompts.length = 0
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(api.prompts.some((p) => p.session === "ses_parent" && p.text.includes("second"))).toBe(true)
    resetQueueLoopsForTests()
  })

  test("heartbeat re-drive reuses the session that spawned /loop, not a stale queue parent", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    const sessionID = "ses_current"
    const { id } = startQueueLoop({ sessionID, objective: "first", cwd, api, heartbeatMs: 0 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    Q.markDone(q, id, Date.now(), "done")
    Q.addGoal(q, "second", Date.now())
    const configPath = join(cwd, ".goal-loop/loop/config.json")
    const config = JSON.parse(readFileSync(configPath, "utf8")) as { parent: string }
    writeFileSync(configPath, JSON.stringify({ ...config, parent: "ses_other" }))
    api.prompts.length = 0

    const d = tickQueueLoop(sessionID, api)

    expect(d?.action).toBe("work")
    expect(api.prompts.some((p) => p.session === sessionID && p.text.includes("second"))).toBe(true)
    expect(api.prompts.some((p) => p.session === "ses_other" && p.text.includes("WORK GOAL"))).toBe(false)
  })

  test("heartbeat re-drive dispatches the next goal after done", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    const { id } = startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: 0 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    // Simulate the worker finishing and the planner adding the next goal.
    Q.markDone(q, id, Date.now(), "done")
    Q.addGoal(q, "second", Date.now())
    api.prompts.length = 0
    const d = tickQueueLoop("ses_parent", api)
    expect(d?.action).toBe("work")
    expect(api.prompts.some((p) => p.session === "ses_parent" && p.text.includes("second"))).toBe(true)
  })

  test("recovers a goal left stuck in 'queued' by a failed first tick", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    // Register the dir without dispatching (start resets, so overwrite with the stuck line after).
    startQueueLoop({ sessionID: "ses_parent", objective: "warmup", cwd, api, heartbeatMs: 0 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    const id = Q.goalId("review recent changes for bugs.")
    writeFileSync(q, JSON.stringify({ id, text: "review recent changes for bugs.", state: "queued", at: Date.now() }) + "\n")
    api.prompts.length = 0
    const d = tickQueueLoop("ses_parent", api)
    expect(d?.action).toBe("work")
    expect(api.prompts.some((p) => p.session === "ses_parent" && p.text.includes(id))).toBe(true)
  })

  test("stopQueueLoop closes the queue so a later tick cannot dispatch", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: 0 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    expect(stopQueueLoop("ses_parent", cwd)).toBe(true)
    expect(Q.isStopped(q)).toBe(true)
    Q.addGoal(q, "stray", Date.now())
    api.prompts.length = 0
    // The tracked dir is cleared, so the heartbeat is gone; a manual tick reads `stopped` -> complete.
    const d = tickQueueLoop("ses_parent", api)
    expect(d).toBeUndefined()
    const status = queueStatus("ses_parent", cwd)
    expect(status.ok).toBe(true)
    expect(status.status!.stopped).toBe(true)
  })

  test("a failed queue stop is reported and still returns false; a throwing reporter does not change the outcome", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: 0 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    // A directory where the queue file belongs makes Q.stop's append fail with EISDIR: the stop did
    // not land, so folding it to a silent false read as "no queue loop was running" with no trace.
    rmSync(q)
    mkdirSync(q)

    const warnings: unknown[][] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args)
    }
    try {
      expect(stopQueueLoop("ses_parent", cwd)).toBe(false)
    } finally {
      console.warn = originalWarn
    }
    expect(warnings).toHaveLength(1)
    expect(String(warnings[0]![0])).toContain("queue loop stop failed")
    expect(String((warnings[0]![1] as { error: string }).error)).toContain("EISDIR")

    console.warn = () => {
      throw new Error("reporter failed")
    }
    try {
      expect(stopQueueLoop("ses_parent", cwd)).toBe(false)
    } finally {
      console.warn = originalWarn
    }
  })

  test("duplicate admission of the same message does not reset or dispatch twice", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    const first = startQueueLoop({ sessionID: "ses_parent", objective: "same", cwd, api, heartbeatMs: 0 })
    const second = startQueueLoop({ sessionID: "ses_parent", objective: "same", cwd, api, heartbeatMs: 0 })
    expect(second.id).toBe(first.id)
    expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(1)
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    expect(Q.count(q, "active")).toBe(1)
    expect(loadConfigFromDir(join(cwd, ".goal-loop/loop")).parent).toBe("ses_parent")
  })

  test("a failed tick is reported once per failure run, loses no goal, and recovery re-arms the report", () => {
    const cwd = tmp()
    let failing = false
    const { api } = flagApi(() => failing)
    const { id } = startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: 0 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    Q.markDone(q, id, Date.now(), "done")
    Q.addGoal(q, "second", Date.now())

    const reports: { sessionID: string; error: unknown }[] = []
    const onTickError = (sessionID: string, error: unknown): void => {
      reports.push({ sessionID, error })
    }
    failing = true
    expect(tickQueueLoop("ses_parent", api, onTickError)).toBeUndefined()
    expect(tickQueueLoop("ses_parent", api, onTickError)).toBeUndefined()
    expect(reports).toHaveLength(1)
    expect(reports[0]!.sessionID).toBe("ses_parent")
    expect(String(reports[0]!.error)).toContain("transport down")
    // The failed dispatch rolled back: the goal is still queued for the next beat.
    expect(Q.count(q, "queued")).toBe(1)

    failing = false
    expect(tickQueueLoop("ses_parent", api, onTickError)?.action).toBe("work")
    expect(reports).toHaveLength(1)

    // A later failure is a new run and reports again.
    Q.markDone(q, Q.activeGoal(q)!.id, Date.now(), "done")
    Q.addGoal(q, "third", Date.now())
    failing = true
    expect(tickQueueLoop("ses_parent", api, onTickError)).toBeUndefined()
    expect(reports).toHaveLength(2)
  })

  test("the scheduled heartbeat reports tick failures through the reporter given at start", async () => {
    const cwd = tmp()
    let failing = false
    const { api, prompts } = flagApi(() => failing)
    const reports: { sessionID: string; error: unknown }[] = []
    const onTickError = (sessionID: string, error: unknown): void => {
      reports.push({ sessionID, error })
    }
    const { id } = startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: 10, onTickError })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    Q.markDone(q, id, Date.now(), "done")
    Q.addGoal(q, "second", Date.now())

    failing = true
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(reports).toHaveLength(1)
    expect(reports[0]!.sessionID).toBe("ses_parent")
    expect(String(reports[0]!.error)).toContain("transport down")
    expect(Q.count(q, "queued")).toBe(1)

    failing = false
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(prompts.some((p) => p.session === "ses_parent" && p.text.includes("second"))).toBe(true)
    resetQueueLoopsForTests()
  })

  test("a beyond-timer-range heartbeat cadence clamps instead of firing in ~1ms", async () => {
    // Above 2^31-1 the heartbeat interval overflows (Bun fires it in ~1ms), so a huge cadence must not tick at once.
    const cwd = tmp()
    let failing = false
    const { api, prompts } = flagApi(() => failing)
    const reports: { sessionID: string; error: unknown }[] = []
    const onTickError = (sessionID: string, error: unknown): void => {
      reports.push({ sessionID, error })
    }
    try {
      const { id } = startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: Number.MAX_SAFE_INTEGER, onTickError })
      const q = join(cwd, ".goal-loop/loop/queue.jsonl")
      Q.markDone(q, id, Date.now(), "done")
      Q.addGoal(q, "second", Date.now())

      failing = true
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(reports).toHaveLength(0)
      expect(prompts.some((p) => p.session === "ses_parent" && p.text.includes("second"))).toBe(false)
    } finally {
      resetQueueLoopsForTests()
    }
  })

  test("a throwing tick reporter does not break the tick or lose the goal", () => {
    const cwd = tmp()
    let failing = false
    const { api } = flagApi(() => failing)
    const { id } = startQueueLoop({ sessionID: "ses_parent", objective: "first", cwd, api, heartbeatMs: 0 })
    const q = join(cwd, ".goal-loop/loop/queue.jsonl")
    Q.markDone(q, id, Date.now(), "done")
    Q.addGoal(q, "second", Date.now())

    failing = true
    const exploded = (): never => {
      throw new Error("reporter exploded")
    }
    expect(tickQueueLoop("ses_parent", api, exploded)).toBeUndefined()
    expect(Q.count(q, "queued")).toBe(1)

    failing = false
    expect(tickQueueLoop("ses_parent", api)?.action).toBe("work")
  })
})
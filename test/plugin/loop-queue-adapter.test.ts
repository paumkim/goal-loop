/**
 * Operational tests for the queue bridge: the synchronous first dispatch, the heartbeat re-drive that
 * recovers a stalled/queued goal, `/loop clear` really stopping the loop, and duplicate admission
 * collapsing. These exercise the real adapter against a temp queue dir and a fake OpenCode API.
 */
import { beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  queueStatus,
  resetQueueLoopsForTests,
  startQueueLoop,
  stopQueueLoop,
  tickQueueLoop,
} from "../../src/plugin/goal-loop/queue-adapter.ts"
import type { OpenCode } from "../../packages/loop/src/engine.ts"
import { Q } from "../../packages/loop/src/queue.ts"
import { loadConfigFromDir } from "../../packages/loop/src/config.ts"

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

const tmp = () => mkdtempSync(join(tmpdir(), "loop-adapter-"))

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
    const q = join(cwd, ".term/loop/queue.jsonl")
    expect(Q.activeGoal(q)?.id).toBe(id)
  })

  test("the worker's done command is resolvable (absolute launcher + --dir)", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    startQueueLoop({ sessionID: "ses_parent", objective: "g", cwd, api, heartbeatMs: 0 })
    const instruction = api.prompts[0]!.text
    expect(instruction).toContain("packages/loop/bin/loop.mjs")
    expect(instruction).toContain("--dir")
    expect(instruction).toContain(join(cwd, ".term/loop"))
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
    const q = join(cwd, ".term/loop/queue.jsonl")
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
    const q = join(cwd, ".term/loop/queue.jsonl")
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
    const q = join(cwd, ".term/loop/queue.jsonl")
    Q.markDone(q, id, Date.now(), "done")
    Q.addGoal(q, "second", Date.now())
    const configPath = join(cwd, ".term/loop/config.json")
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
    const q = join(cwd, ".term/loop/queue.jsonl")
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
    const q = join(cwd, ".term/loop/queue.jsonl")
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
    const q = join(cwd, ".term/loop/queue.jsonl")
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

  test("duplicate admission of the same message does not reset or dispatch twice", () => {
    const cwd = tmp()
    const api = new FakeAPI()
    const first = startQueueLoop({ sessionID: "ses_parent", objective: "same", cwd, api, heartbeatMs: 0 })
    const second = startQueueLoop({ sessionID: "ses_parent", objective: "same", cwd, api, heartbeatMs: 0 })
    expect(second.id).toBe(first.id)
    expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(1)
    const q = join(cwd, ".term/loop/queue.jsonl")
    expect(Q.count(q, "active")).toBe(1)
    expect(loadConfigFromDir(join(cwd, ".term/loop")).parent).toBe("ses_parent")
  })
})
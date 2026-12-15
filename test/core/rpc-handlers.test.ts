import { describe, expect, test } from "bun:test"
import type { WorkLoopSnapshot } from "../../src/core/foundation/types.ts"
import { createRpcHandlers } from "../../src/runtime/rpc-handlers.ts"
import { GoalRpc } from "../../src/runtime/rpc.ts"

const silentLog = { info() {}, warn() {}, error() {} }

const workSnapshot = (): WorkLoopSnapshot => ({ armed: true, idleSinceMs: 5_000, reportSeen: true })

describe("work RPC handler", () => {
  test("returns the watcher snapshot, null when unarmed/absent, and rejects on failure", async () => {
    const snapshot = workSnapshot()
    const withWork = createRpcHandlers({ log: silentLog, workStatus: (sessionID) => (sessionID === "ses_test" ? snapshot : undefined) })
    expect(await withWork.work({ sessionID: "ses_test" })).toEqual({ work: snapshot })
    expect(await withWork.work({ sessionID: "ses_other" })).toEqual({ work: null })
    // No workStatus dep at all (lightweight constructions) answers null.
    expect(await createRpcHandlers({ log: silentLog }).work({ sessionID: "ses_test" })).toEqual({ work: null })
    // A throwing status source rejects (the TUI poller keeps its last paint on rejection).
    const broken = createRpcHandlers({ log: silentLog, workStatus: () => { throw new Error("watcher exploded") } })
    await expect(broken.work({ sessionID: "ses_test" })).rejects.toThrow("watcher exploded")
  })

  test("malformed input answers null without calling the status source", async () => {
    let calls = 0
    const handlers = createRpcHandlers({ log: silentLog, workStatus: () => { calls++; return workSnapshot() } })
    for (const input of [undefined, null, {}, { sessionID: "" }, { sessionID: 42 }, "garbage"]) {
      expect(await handlers.work(input)).toEqual({ work: null })
    }
    expect(calls).toBe(0)
  })

  test("a failed status read is warned and rejects; a successful read warns about nothing", async () => {
    const warnings: Array<{ message: string; extra?: Record<string, unknown> }> = []
    const log = {
      info() {},
      warn(message: string, extra?: Record<string, unknown>) { warnings.push({ message, extra }) },
      error() {},
    }
    await createRpcHandlers({ log, workStatus: () => workSnapshot() }).work({ sessionID: "ses_test" })
    expect(warnings).toEqual([])
    const broken = createRpcHandlers({ log, workStatus: () => { throw new Error("watcher exploded") } })
    await expect(broken.work({ sessionID: "ses_test" })).rejects.toThrow("watcher exploded")
    expect(warnings).toEqual([{ message: "goal rpc work failed", extra: { error: "watcher exploded" } }])
  })

  test("a throwing warn logger cannot break the benign fallback", async () => {
    const throwingLog = {
      info() {},
      warn() { throw new Error("logger broken") },
      error() {},
    }
    const handlers = createRpcHandlers({ log: throwingLog })
    expect(await handlers.work({ sessionID: "" })).toEqual({ work: null })
    const broken = createRpcHandlers({ log: throwingLog, workStatus: () => { throw new Error("watcher exploded") } })
    await expect(broken.work({ sessionID: "ses_test" })).rejects.toThrow("watcher exploded")
  })

  test("the handler set matches the GoalRpc contract exactly", () => {
    expect(Object.keys(createRpcHandlers({ log: silentLog })).sort()).toEqual(Object.keys(GoalRpc.methods).sort())
  })
})

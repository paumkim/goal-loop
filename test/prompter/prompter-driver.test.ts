import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createServer } from "node:net"
import { budgetStoppedResult, extractResult, isTerminal, liveBudgetStop, pickFreePort, writeLogLine } from "../../src/prompter/driver.ts"
import { DEFAULT_CONFIG } from "../../src/prompter/defaults.ts"
import { GoalRpc } from "../../src/prompter/goal-rpc.ts"
import { reviewLines } from "../../src/prompter/review.ts"
import type { TaskState } from "../../src/prompter/types.ts"

describe("driver live budget enforcement", () => {
  const config = { ...DEFAULT_CONFIG, maxSpendUsd: 0.5, maxTokens: 1_000 }
  const overBudget = { status: "achieved", reason: "done", spend: { cost: 0.75, input: 600, output: 500 } }

  test("the spend and token caps are read from the live goal record during the task", () => {
    // The CLI budget is only noted after runTask returns, so polling it alone can never stop overspend.
    expect(liveBudgetStop(config, overBudget)).toMatch(/spent/)
    expect(liveBudgetStop({ ...config, maxSpendUsd: 0 }, overBudget)).toMatch(/tokens/)
  })

  test("zero caps mean unlimited and under-cap records do not stop", () => {
    expect(liveBudgetStop(config, { status: "active", spend: { cost: 0.1, input: 10, output: 10 } })).toBeUndefined()
    expect(liveBudgetStop({ ...config, maxSpendUsd: 0, maxTokens: 0 }, overBudget)).toBeUndefined()
    expect(liveBudgetStop(config, null)).toBeUndefined()
  })

  test("cache and reasoning tokens count toward the live token cap", () => {
    const limited = { ...config, maxSpendUsd: 0, maxTokens: 100 }
    // input+output alone is 80 (under cap); adding reasoning/cacheRead/cacheWrite makes 105 (over).
    const record = { status: "active", spend: { cost: 0, input: 40, output: 40, reasoning: 10, cacheRead: 10, cacheWrite: 5 } }
    expect(extractResult(record).tokens).toBe(105)
    expect(liveBudgetStop(limited, record)).toMatch(/tokens/)
  })

  test("a breach forces a failed result even when the goal reached a terminal achieved", () => {
    const result = extractResult(overBudget)
    expect(result.status).toBe("achieved")
    const forced = budgetStoppedResult(result, "budget: spent $0.75 of $0.50")
    expect(forced.status).toBe("failed")
    expect(forced.reason).toContain("budget: spent")
  })
})

describe("driver result extraction", () => {
  test("reads status, turns, cost, and all five token categories from a goal record", () => {
    const result = extractResult({
      status: "achieved", reason: "done", turns: 7,
      spend: { cost: 0.42, input: 1000, output: 200, reasoning: 40, cacheRead: 50, cacheWrite: 10 },
    })
    expect(result.status).toBe("achieved")
    expect(result.turns).toBe(7)
    expect(result.costUsd).toBeCloseTo(0.42)
    // 1000 input + 200 output + 40 reasoning + 50 cacheRead + 10 cacheWrite = 1300.
    expect(result.tokens).toBe(1300)
  })

  test("fails closed on missing or malformed records", () => {
    expect(extractResult(null).status).toBe("failed")
    expect(extractResult({ status: 5, spend: "bad" }).costUsd).toBe(0)
  })

  test("writeLogLine drops writes after the stream ends and never throws", () => {
    const writes: string[] = []
    let writable = true
    const stream = { get writable() { return writable }, write: (line: string) => { writes.push(line) } }
    expect(() => {
      writeLogLine(stream, "one\n")
      writable = false // stream.end() was called by a SIGTERM while the child still had output to flush
      writeLogLine(stream, "two\n")
    }).not.toThrow()
    expect(writes).toEqual(["one\n"])
  })

  test("the RPC contract has no runtime dependency on the optional @opencode/plugin peer", () => {
    const source = readFileSync(new URL("../../src/prompter/goal-rpc.ts", import.meta.url), "utf8")
    expect(source).not.toMatch(/import\s*\{[^}]*\}\s*from\s*["']@opencode\/plugin/)
    expect(GoalRpc.id).toBe("goal")
    expect(Object.keys(GoalRpc.methods)).toContain("get")
  })

  test("terminal statuses match goal-loop vocabulary", () => {
    expect(isTerminal("achieved")).toBe(true)
    expect(isTerminal("impossible")).toBe(true)
    expect(isTerminal("cleared")).toBe(true)
    expect(isTerminal("failed")).toBe(true)
    expect(isTerminal("active")).toBe(false)
    expect(isTerminal(undefined)).toBe(false)
  })

  test("pickFreePort hands out a port the server can actually bind", async () => {
    const port = await pickFreePort()
    expect(Number.isInteger(port)).toBe(true)
    expect(port).toBeGreaterThan(0)
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(port, "127.0.0.1", resolve)
    })
    expect(server.address()).toMatchObject({ port })
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  test("pickFreePort avoids a port already held by another server", async () => {
    const occupied = await pickFreePort()
    const holder = createServer()
    await new Promise<void>((resolve, reject) => {
      holder.once("error", reject)
      holder.listen(occupied, "127.0.0.1", resolve)
    })
    try {
      for (let i = 0; i < 5; i++) expect(await pickFreePort()).not.toBe(occupied)
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()))
    }
  })

  test("reviewLines lists only in-review tasks with branch evidence", () => {
    const base = { id: "abc", repo: "/r", branch: "autonomy/abc", worktree: "/wt/abc", objective: "do the thing", status: "in_review" } as TaskState
    const lines = reviewLines([base, { ...base, id: "def", status: "merged" }])
    expect(lines).toContain("abc")
    expect(lines).toContain("autonomy/abc")
    expect(lines).not.toContain("def")
    expect(reviewLines([{ ...base, status: "merged" }])).toContain("no tasks awaiting review")
  })
})

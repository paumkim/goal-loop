/**
 * Retirement guard for goal-runtime wake handling. The controller that restored paused goal records,
 * resumed them on a real user prompt, and judged harness-child completion reports is deleted, and with
 * it the goal RPC surface (arm/status/clear/verdict). What survives is the work-loop RPC alone, so a
 * seeded goal record must stay untouched and no prompt may be synthesized from it.
 */
import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { GoalRpc } from "../../src/runtime/rpc.ts"
import { context, repository, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

describe("goal-runtime wakes are retired", () => {
  test("the RPC contract carries the work-loop methods plus newTab", () => {
    expect(Object.keys((GoalRpc as any).methods)).toEqual(["work", "stop", "newTab"])
  })

  test("a seeded goal record is never read, resumed or rewritten by prompts", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage } = context(directory)
    const paused = {
      version: 1,
      id: "goal_paused",
      sessionID: "ses_1",
      directory,
      condition: "the parser is correct",
      status: "paused",
      setAt: 1_000_000,
      startedAt: 1_000_000,
      turns: 2,
      stall: 2,
      retries: 0,
      baseline: { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      history: [],
      pauseCause: "stall",
      reason: "No progress: 2 turns in a row without tool use.",
    }
    storage.set("goal/v1/ses_1", paused)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const report = '<background-result kind="subagent" sessionID="ses_child" state="completed">work done</background-result>'
      await hooks.prompt!({ sessionID: "ses_1", messageID: "msg_wake", prompt: { text: report }, metadata: {}, delivery: "steer" })
      await hooks.prompt!({ sessionID: "ses_1", messageID: "msg_user", prompt: { text: "keep going" }, metadata: {}, delivery: "steer" })
      expect(storage.get("goal/v1/ses_1")).toEqual(paused)
      expect(calls.prompts).toEqual([])
    } finally {
      await dispose?.()
    }
  })
})

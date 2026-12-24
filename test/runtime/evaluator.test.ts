/**
 * Retirement guard: this file pinned Evaluator verdicts: native reports, consensus votes, repair escalation, abstention, model inheritance and slow-provider budgets.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import { GoalRpc } from "../../src/runtime/rpc.ts"
import { retired } from "./controller-harness.ts"

describe("evaluator is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/evaluator.ts")
    await retired("../../src/core/judging/evaluator-agent.ts")
  })

  test("the verdict RPC surface is gone: the client contract carries work, stop and newTab only", () => {
    expect(Object.keys(GoalRpc.methods)).toEqual(["work", "stop", "newTab"])
  })
})

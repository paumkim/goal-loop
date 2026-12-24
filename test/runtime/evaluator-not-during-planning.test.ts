/**
 * Retirement guard: this file pinned that the arm-time planner owned the window
 * so a parent completion started no verdict on the evaluator child.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import { GoalRpc } from "../../src/runtime/rpc.ts"
import { retired } from "./controller-harness.ts"

describe("evaluator-not-during-planning is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/controller.ts")
    await retired("../../src/runtime/store.ts")
    await retired("../../src/runtime/evaluator.ts")
  })

  test("the verdict RPC surface is gone: the client contract carries work, stop and newTab only", () => {
    expect(Object.keys(GoalRpc.methods)).toEqual(["work", "stop", "newTab"])
  })
})

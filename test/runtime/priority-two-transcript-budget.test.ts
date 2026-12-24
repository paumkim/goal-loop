/**
 * Retirement guard: this file pinned the evaluator transcript budget: the configured clamp and the evidence marker kept or dropped by it.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import { GoalRpc } from "../../src/runtime/rpc.ts"
import { retired } from "./controller-harness.ts"

describe("priority-two-transcript-budget is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/controller.ts")
    await retired("../../src/runtime/store.ts")
  })

  test("the verdict RPC surface is gone: the client contract carries work, stop and newTab only", () => {
    expect(Object.keys(GoalRpc.methods)).toEqual(["work", "stop", "newTab"])
  })
})

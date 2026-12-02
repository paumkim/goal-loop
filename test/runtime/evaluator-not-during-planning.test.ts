import { test, expect } from "bun:test"
import { GoalController } from "../../src/runtime/controller.ts"
import { GoalStore } from "../../src/runtime/store.ts"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { CommitPolicy, UsageSnapshot } from "../../src/core/foundation/types.ts"
import type { EvaluationRequest, EvaluationResult } from "../../src/runtime/ports.ts"
import { FakeClock, MemoryStorage } from "./controller-harness.ts"

function makeController(calls: EvaluationRequest[]) {
  const commit: CommitPolicy = { required: false, branch: "dev", reason: "test" }
  return new GoalController({
    config: resolveConfig({}),
    directory: "/tmp",
    commit,
    clock: new FakeClock(),
    store: new GoalStore(new MemoryStorage(), () => {}),
    log: { info() {}, warn() {}, error() {} },
    newId: (() => { let n = 0; return () => `g${++n}` })(),
    session: {
      prompt: async () => {},
      synthetic: async () => {},
      usage: async (): Promise<UsageSnapshot> => ({ cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }),
      compact: async () => {},
    },
    evaluator: {
      evaluate: async (req: EvaluationRequest): Promise<EvaluationResult> => { calls.push(req); return { verdict: "not_met", reason: "no" } },
    },
    background: { busy: async () => ({ subagents: 0, shells: 0 }) },
    emitter: { changed: () => {}, notice: () => {} },
  })
}

test("a parent completion while the arm-time planner owns the window starts no verdict on the evaluator child", async () => {
  const calls: EvaluationRequest[] = []
  const controller = makeController(calls)
  await controller.set({ sessionID: "ses_1", condition: "x", delivery: "steer" })
  // showPlanning: arm-time planner owns the window; parent is parked until the plan summary lands.
  controller.showPlanning("ses_1", "x")
  calls.length = 0

  await controller.onExecutionSucceeded("ses_1")

  expect(calls.length).toBe(0)
})

test("once planning ends, a parent completion evaluates as before", async () => {
  const calls: EvaluationRequest[] = []
  const controller = makeController(calls)
  await controller.set({ sessionID: "ses_1", condition: "x", delivery: "steer" })
  controller.showPlanning("ses_1", "x")
  controller.endPlanning("ses_1")
  calls.length = 0

  await controller.onExecutionSucceeded("ses_1")

  expect(calls.length).toBe(1)
})

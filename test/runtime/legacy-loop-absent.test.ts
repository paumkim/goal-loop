/**
 * The judge-driven goal machinery is retired. The controller that advanced it, the evaluator that
 * planned and judged it, and the store that persisted it were deleted when `/goal` became the
 * host's native command, so no runtime entry point for them may come back. The surviving runtime
 * is the background tracker, the execution-event router, compaction notices, messaging, session
 * reports, run state and the work RPC. The compactor's host-compaction lifecycle is the nearest
 * surviving surface to the old goal loop, so its contract is pinned here too.
 */
import { describe, expect, test } from "bun:test"
import { AutoCompactor } from "../../src/runtime/compactor.ts"
import { retired } from "./controller-harness.ts"

describe("goal runtime entry points are absent", () => {
  test("the controller, evaluator and store modules are gone", async () => {
    await retired("../../src/runtime/controller.ts")
    await retired("../../src/runtime/evaluator.ts")
    await retired("../../src/runtime/store.ts")
  })

  test("the surviving compactor only reports host compaction outcomes", () => {
    const methods = Object.getOwnPropertyNames(AutoCompactor.prototype)
    expect(methods).toContain("noteCompactionEnded")
    // The in-flight marker and boundary compaction had no reader left: they are retired too.
    expect(methods).not.toContain("noteCompactionStarted")
    expect(methods).not.toContain("onCompactionLanded")
    expect(methods).not.toContain("compactAtBoundary")
  })
})

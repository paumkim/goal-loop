/**
 * Retirement guard: this file pinned in-memory terminal-goal retention: the retention cap, live-record protection and peek reads that never prove absence.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import type { Notice } from "../../src/core/foundation/types.ts"
import { testCompactor } from "./controller-harness.ts"
import { retired } from "./controller-harness.ts"

describe("terminal-goal-retention is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/controller.ts")
    await retired("../../src/runtime/store.ts")
  })

  test("the surviving compactor still reports a host compaction failure", () => {
    const notices: Notice[] = []
    testCompactor(notices).noteCompactionEnded("ses_1", false, "provider exploded")
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ sessionID: "ses_1", kind: "compact", level: "warning", message: "provider exploded" })
  })
})

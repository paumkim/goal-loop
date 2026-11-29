/**
 * Regression for the loop-advance ledger read. `selectBacklogSuggestion` runs on the fallback
 * planner path, which also emits and commits; the ledger read must be awaitable so the event loop
 * stays free while a growing backlog is read. The injected reader is a seam that proves the function
 * suspends on the read instead of doing blocking I/O under the hood.
 */
import { describe, expect, test } from "bun:test"
import { selectBacklogSuggestion } from "../../src/runtime/controller/verdict.ts"
import type { GoalRecord } from "../../src/core/types.ts"

const record = {
  condition: "do the work",
  status: "active",
  completedConditions: [],
  loopHistory: [],
} as unknown as GoalRecord

const ledger = JSON.stringify({
  version: 1,
  items: [
    {
      id: "speed-item",
      title: "Speed item",
      category: "speed",
      priority: 1,
      impact: "high",
      risk: "low",
      status: "open",
      finding: "A hot-path read blocks.",
      improvement: "Await the read.",
      evidence: ["evidence"],
      dedupeKeys: ["speed-item"],
    },
  ],
})

describe("selectBacklogSuggestion async ledger read", () => {
  test("suspends on the read so a concurrent event runs before the ledger resolves", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let resolvedBeforeTick = false

    const pending = selectBacklogSuggestion("/tmp/any", record, [], async () => {
      await gate
      return ledger
    })
    expect(pending).toBeInstanceOf(Promise)
    pending.then(() => { resolvedBeforeTick = true })

    // This timer callback can only fire before the read settles if the selection awaits the reader.
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(resolvedBeforeTick).toBe(false)

    release()
    const result = await pending
    expect(result?.id).toBe("speed-item")
  })

  test("an unreadable ledger resolves to undefined instead of throwing", async () => {
    const result = await selectBacklogSuggestion("/tmp/any", record, [], async () => {
      throw new Error("ENOENT")
    })
    expect(result).toBeUndefined()
  })
})

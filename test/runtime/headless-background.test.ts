/**
 * Headless-session tracking was removed: goal-loop rides the native OpenCode session and creates no headless
 * sessions of its own. Prototype and behavior pins catch a method that survived under a different call site.
 * Retired-symbol absence from the runtime/hook sources is mechanical and now lives in the wiring-audit
 * gate (`retired-headless-symbols-absent` in script/gate/wiring-audit.ts) — a reintroduced declaration no
 * current test exercises must still red, and a gate scan is the enumerating harness for that.
 * The separate nested-headless guard is a different concern and is deliberately not covered here.
 */
import { describe, expect, test } from "bun:test"
import { BackgroundTracker } from "../../src/runtime/background.ts"

const RETIRED = ["noteHeadless", "settleHeadless", "headlessCount"] as const

describe("headless session tracking is absent from the runtime", () => {
  test("the tracker exposes its surviving methods, not the retired headless methods", () => {
    const methods = Object.getOwnPropertyNames(BackgroundTracker.prototype)
    expect(methods).toContain("busy")
    expect(methods).not.toContain("noteInternal")
    expect(methods).toContain("otherParentAddresses")
    for (const symbol of RETIRED.slice(0, 3)) expect(methods).not.toContain(symbol)
  })

  test("busy counts only real descendant sessions and shells", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => undefined })
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })

    tracker.executionStarted("ses_worker")
    tracker.sessionCreated("ses_worker", "ses_owner")
    tracker.shellCreated("sh-1", "running", "ses_owner")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 1, shells: 1 })
    expect(await tracker.busy("ses_worker")).toEqual({ subagents: 0, shells: 0 })

    tracker.executionEnded("ses_worker")
    tracker.shellEnded("sh-1")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })
  })

  test("deleting a session forgets its own entry and its shells", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => undefined })
    tracker.executionStarted("ses_owner")
    tracker.shellCreated("sh-1", "running", "ses_owner")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 1 })
    tracker.sessionDeleted("ses_owner")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })
  })
})

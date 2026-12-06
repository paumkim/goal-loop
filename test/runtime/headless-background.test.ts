/**
 * Headless-session tracking was removed: goal-loop rides the native OpenCode session and creates no headless
 * sessions of its own. Source-text pins catch a reintroduced parser or registry even when no current test
 * exercises it; prototype and behavior pins catch a method that survived under a different call site.
 * The separate nested-headless guard is a different concern and is deliberately not covered here.
 *
 * Formally kept pin (residual-src-read-test-pins): retired-symbol absence has no behavioral
 * equivalent — a reintroduced declaration no current test exercises must still red.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { BackgroundTracker } from "../../src/runtime/background.ts"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const RETIRED = [
  "noteHeadless",
  "settleHeadless",
  "headlessCount",
  "headlessToolSignal",
  "headlessReportName",
  "headlessReportNameFromText",
  "HEADLESS_DISPATCH_TOOLS",
  "HeadlessToolEvent",
  "HeadlessToolSignal",
] as const

const TOOL_NAMES = ["headless_run", "headless_prompt", "headless_wait", "headless_stop"] as const

describe("headless session tracking is absent from the runtime", () => {
  test("no retired declaration, import, property or call remains in the runtime or its hooks", () => {
    for (const path of [
      "src/runtime/background.ts",
      "src/plugin/hooks/tools.ts",
      "src/plugin/host-hooks.ts",
    ]) {
      const source = read(path)
      expect(source.length, `${path} must be readable`).toBeGreaterThan(100)
      for (const symbol of [...RETIRED, ...TOOL_NAMES]) {
        expect(new RegExp(`\\b${symbol}\\b`).test(source), `${path} still carries ${symbol}`).toBe(false)
      }
    }
  })

  test("the tracker exposes its surviving methods, not the retired headless methods", () => {
    const methods = Object.getOwnPropertyNames(BackgroundTracker.prototype)
    expect(methods).toContain("busy")
    expect(methods).toContain("noteInternal")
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

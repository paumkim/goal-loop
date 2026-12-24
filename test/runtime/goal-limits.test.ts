/**
 * Retirement guard: this file pinned goal condition length limits: the config default, the 100k paste, astral-plane counting and the controller's command admission.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import { retired } from "./controller-harness.ts"

describe("goal-limits is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/controller.ts")
    await retired("../../src/runtime/store.ts")
  })

  test("the surviving parse surface keeps parseBool and drops goal parsing", async () => {
    const parse = await import("../../src/core/parse.ts")
    expect(Object.keys(parse).sort()).toEqual(["TAB_TITLE_MAX_CHARS", "containsSponsoredPayload", "deriveTabTitle", "mayContainSponsoredBlock", "parseBool", "parseTabDirective", "parseWorkTrigger", "stripSponsoredBlock", "stripSponsoredPayload"])
    expect(parse.parseBool("true")).toBe(true)
    expect(parse.parseBool("nope")).toBeUndefined()
  })
})

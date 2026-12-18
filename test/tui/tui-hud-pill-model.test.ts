/**
 * The motion guard is the one pill-era HUD helper that survived the goal retirement: NO_COLOR and
 * TERM=dumb must still disable animation. The pill model, ambient breath, pin suffix and terminal
 * acknowledgment were retired with the goal HUD (src/core/ui/hud.ts now exports only the work-loop
 * text helpers, the idle target and this guard), so their suites are gone with the code.
 */
import { describe, expect, test } from "bun:test"
import { motionDisabled } from "../../src/core/ui/hud.ts"

describe("motionDisabled", () => {
  test("NO_COLOR and TERM=dumb each disable motion; other terminals keep it", () => {
    expect(motionDisabled({ NO_COLOR: "" })).toBe(true)
    expect(motionDisabled({ NO_COLOR: "1" })).toBe(true)
    expect(motionDisabled({ TERM: "dumb" })).toBe(true)
    expect(motionDisabled({ TERM: "xterm-256color" })).toBe(false)
    expect(motionDisabled({})).toBe(false)
  })
})

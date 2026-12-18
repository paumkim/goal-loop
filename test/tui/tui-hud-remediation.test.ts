/**
 * Retirement guard: failure-first HUD remediation.
 *
 * remediationFor (the failed/impossible/retry-streak/pause-cause remedy planner) was removed from
 * src/core/ui/hud.ts with the goal HUD. hud.ts now exports only the work-loop text helpers, the
 * idle target and the motion guard, so the tones and remedy strings this suite pinned have no
 * producer left.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/** The complete surviving HUD surface: work-loop text, the idle target and the motion guard. */
const SURVIVING = ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"]

describe("the HUD remediation planner is retired", () => {
  test("hud.ts exports only the surviving work-loop surface", () => {
    expect(Object.keys(Hud).sort()).toEqual([...SURVIVING].sort())
  })
})

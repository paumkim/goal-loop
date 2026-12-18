/**
 * Retirement guard: the HUD card row planner.
 *
 * evaluatorHint (with EVALUATOR_HINT_CARD and EVALUATOR_HINT_FULL) was the last HudCard row
 * planner; it was removed from src/core/ui/hud.ts with the HUD card and the goal HUD. hud.ts now
 * exports only the work-loop text helpers, the idle target and the motion guard.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/** The complete surviving HUD surface: work-loop text, the idle target and the motion guard. */
const SURVIVING = ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"]

describe("the HUD card row planner is retired", () => {
  test("hud.ts exports only the surviving work-loop surface", () => {
    expect(Object.keys(Hud).sort()).toEqual([...SURVIVING].sort())
  })
})

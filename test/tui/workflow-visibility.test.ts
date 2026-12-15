/**
 * Retirement guard: the workflow visibility model.
 *
 * workflowRows, flowBadge and activityWord were removed from src/core/ui/hud.ts with the goal HUD:
 * the judge/children/steer/verify rows and the one wait wording they painted have no surface left.
 * hud.ts now exports only the work-loop text helpers, the idle target and the motion guard.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/** The complete surviving HUD surface: work-loop text, the idle target and the motion guard. */
const SURVIVING = ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"]

describe("the workflow visibility model is retired", () => {
  test("hud.ts exports only the surviving work-loop surface", () => {
    expect(Object.keys(Hud).sort()).toEqual([...SURVIVING].sort())
  })
})

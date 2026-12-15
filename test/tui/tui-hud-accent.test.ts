/**
 * Retirement guard: the HUD card accent mappers.
 *
 * stateAccentColor, borderAccentColor, verdictAccentColor, verdictEntryAccentColor,
 * achievedAckAccentColor and fixAccentColor were removed from src/core/ui/hud.ts when the HUD card
 * and the goal HUD retired; hud.ts now exports only the work-loop text helpers, the idle target
 * and the motion guard.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/** The complete surviving HUD surface: work-loop text, the idle target and the motion guard. */
const SURVIVING = ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"]

describe("the HUD card accent mappers are retired", () => {
  test("hud.ts exports only the surviving work-loop surface", () => {
    expect(Object.keys(Hud).sort()).toEqual([...SURVIVING].sort())
  })
})

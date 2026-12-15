/**
 * Retirement guard: the HUD context menu model.
 *
 * contextMenuRows, nextMenuIndex and CONTEXT_MENU_CLEAR were removed from src/core/ui/hud.ts with
 * the goal HUD: the composer-top stripe has no menu, so the row order and the keyboard-selection
 * arithmetic this suite pinned have no caller left. hud.ts now exports only the work-loop text
 * helpers, the idle target and the motion guard.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/** The complete surviving HUD surface: work-loop text, the idle target and the motion guard. */
const SURVIVING = ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"]

describe("the HUD context menu model is retired", () => {
  test("hud.ts exports only the surviving work-loop surface", () => {
    expect(Object.keys(Hud).sort()).toEqual([...SURVIVING].sort())
  })
})

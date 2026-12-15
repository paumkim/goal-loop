/**
 * Retirement guard: the reduced-color pill and acknowledgment glyphs.
 *
 * pillModel and terminalPill were removed from src/core/ui/hud.ts with the goal HUD (the dialog
 * footer they sat next to went earlier with src/hud-card.tsx). hud.ts now exports only the
 * work-loop text helpers, the idle target and the motion guard, so the ASCII demotion this suite
 * pinned has no glyph producer left.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/** The complete surviving HUD surface: work-loop text, the idle target and the motion guard. */
const SURVIVING = ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"]

describe("the reduced-color pill glyphs are retired", () => {
  test("hud.ts exports only the surviving work-loop surface", () => {
    expect(Object.keys(Hud).sort()).toEqual([...SURVIVING].sort())
  })
})

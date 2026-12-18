/**
 * Retirement guard: the stale-session predicates for the goal cache.
 *
 * staleUnprovenSessionIDs, staleRecentlyTerminalSessionIDs and expiredTerminalSessionIDs (with
 * STALE_LIVE_ENTRY_MS and RECENT_TERMINAL_WINDOW_MS) were removed from src/core/ui/hud.ts with the
 * goal cache and HUD. hud.ts now exports only the work-loop text helpers, the idle target and the
 * motion guard, so the staleness floors and terminal windows this suite pinned have no reader left.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/** The complete surviving HUD surface: work-loop text, the idle target and the motion guard. */
const SURVIVING = ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"]

describe("the goal-cache stale-session predicates are retired", () => {
  test("hud.ts exports only the surviving work-loop surface", () => {
    expect(Object.keys(Hud).sort()).toEqual([...SURVIVING].sort())
  })
})

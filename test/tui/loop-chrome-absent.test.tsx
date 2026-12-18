/**
 * A plain `/goal` must paint no chrome from the retired judge-driven loop: no loop rail/pips, no
 * `◎ loop` state word, no compaction marker. The status dialog that used to render that frame was
 * deleted with the goal HUD, so its absence is pinned as a retirement guard, alongside the final
 * HUD surface: only the work-loop text helpers, the idle target and the motion guard remain.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/**
 * Assert that a module retired with the goal machinery can no longer be imported. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time: the
 * check is the runtime resolution itself, so restoring the module turns the guard red.
 */
const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("plain /goal dialog has no loop chrome", () => {
  test("the status dialog module is retired", async () => {
    await retired("../../src/status-dialog.tsx")
  })
})

describe("HUD helper surface after loop-chrome removal", () => {
  test("hud.ts exports only the surviving work-loop helpers", () => {
    // The compact/menu helpers (isCompactHot, compactMarker, landingSuffix, contextMenuRows) and
    // the whole goal pill/card model went with the goal HUD.
    expect(Object.keys(Hud).sort()).toEqual(
      ["WORK_IDLE_TARGET_MS", "motionDisabled", "workElapsedText", "workIdleText"].sort(),
    )
  })
})

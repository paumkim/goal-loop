/**
 * Retirement guard: HudCard's row planning and rendering.
 *
 * HudCard (src/hud-card.tsx) was deleted with the goal HUD: the context-meter row, the why row and the fresh-goal evaluator teaching hint it painted have no renderer now. The pure HUD helpers that survive live in src/core/ui/hud.ts and are pinned by the remaining HUD tests.
 */
import { describe, expect, test } from "bun:test"

/**
 * Assert that a module retired with the goal machinery can no longer be imported. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time: the
 * check is the runtime resolution itself, so restoring the module turns the guard red.
 */
const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("HudCard's row planning and rendering is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
    await retired("../../src/status-dialog.tsx")
  })
})

/**
 * Retirement guard: the HUD card and pill alignment invariants.
 *
 * HudCard was deleted with the goal HUD, so the alignment invariants this suite measured against real painted card frames (hanging state bar, label grid, width ladder, mono arm) have no card to measure. The pill model that survives is pinned by the remaining HUD tests.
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

describe("the HUD card and pill alignment invariants is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
  })
})

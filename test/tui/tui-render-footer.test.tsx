/**
 * Retirement guard: DialogFooter's label tiers.
 *
 * DialogFooter (src/hud-card.tsx) was deleted with the goal HUD: no dialog footer paints in the stripped TUI, which keeps only the composer-top stripe, notice toasts and tab events. The footer's width tiers have no renderer left.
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

describe("DialogFooter's label tiers is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
  })
})

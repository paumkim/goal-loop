/**
 * Retirement guard: HudCard's render states.
 *
 * HudCard was deleted with the goal HUD: its render states, row-plan ceiling, arming, spend ledger and menu-selection paint have no renderer. The pure row and pill helpers that survive are pinned by the remaining HUD tests.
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

describe("HudCard's render states is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
  })
})

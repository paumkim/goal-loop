/**
 * Retirement guard: the HUD card's right-click context menu render.
 *
 * HudCard was deleted with the goal HUD. Its right-click context menu (rows, doors, inert wiring) went with it; the pure row model that survives in src/core/ui/hud.ts is pinned by the remaining HUD helper tests.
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

describe("the HUD card's right-click context menu render is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
  })
})

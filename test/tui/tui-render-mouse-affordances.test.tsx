/**
 * Retirement guard: the HUD's mouse copy affordances.
 *
 * HudCard and StatusDialogBody were deleted with the goal HUD, taking their mouse copy wiring, in-modal acknowledgments, hover grammar and button discipline with them. No clickable HUD surface survives (the composer stripe is inert), so the guard pins the deleted modules.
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

describe("the HUD's mouse copy affordances is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
    await retired("../../src/status-dialog.tsx")
  })
})

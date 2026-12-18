/**
 * Retirement guard: the context meter's render-layer re-derivation.
 *
 * The context meter row, estimateContextTokens (src/core/judging/context-size.ts) and the HUD/dialog surfaces that painted them were deleted with the goal machinery. Nothing in the stripped TUI renders a context count, so the carry-forward-without-flicker behavior this suite proved has no renderer left.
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

describe("the context meter's render-layer re-derivation is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
    await retired("../../src/status-dialog.tsx")
    await retired("../../src/core/judging/context-size.ts")
  })
})

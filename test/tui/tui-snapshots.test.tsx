/**
 * Retirement guard: the byte-exact HUD and dialog frame snapshots.
 *
 * HudCard, DialogFooter, StatusDialogBody and the history views were deleted with the goal HUD, so the named layout states this suite pinned byte-for-byte (empty/armed, evaluating, met, hot, failed, dashboard sections, dialog body) have no surfaces left. The ambient composer stripe is covered by the work-timer and activity tests instead. The committed snapshot file was deleted with the surfaces: nothing reads it, and a reintroduced snapshot call would regenerate it.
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

describe("the byte-exact HUD and dialog frame snapshots is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/hud-card.tsx")
    await retired("../../src/status-dialog.tsx")
    await retired("../../src/tui-history.tsx")
  })
})

/**
 * Retirement guard: the status dialog's tab-flip instance lifetime.
 *
 * StatusDialogBody and the history block it shared between the overview and ledger tabs were deleted with the goal HUD. The TUI keeps only the composer-top activity/work stripe, notice toasts, tab events and the error boundary, so the regression this suite pinned (a there-and-back tab flip disposing the shared history block and clearing its transient state) has no renderer left to regress.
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

describe("the status dialog's tab-flip instance lifetime is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
    await retired("../../src/tui-history.tsx")
  })
})

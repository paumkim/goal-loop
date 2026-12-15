/**
 * Retirement guard: the status dialog's real-record crash regression.
 *
 * StatusDialogBody and the dossier/ledger views were deleted with the goal HUD. The two captured goal records that once crashed the dialog can no longer be rendered through it, so the guard pins the dialog module's absence rather than pretending to replay the crash.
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

describe("the status dialog's real-record crash regression is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
    await retired("../../src/tui-history.tsx")
  })
})

/**
 * Retirement guard: StatusDialogBody's overview and ledger branches.
 *
 * StatusDialogBody and HistoryBlock were deleted with the goal HUD. The overview/ledger branch selection, snapshot staleness, state words, context meter and retry watch this suite rendered no longer exist; the surviving composer stripe is covered by the work-timer and activity tests.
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

describe("StatusDialogBody's overview and ledger branches is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
    await retired("../../src/tui-history.tsx")
  })
})

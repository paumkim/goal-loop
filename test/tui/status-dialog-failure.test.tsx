/**
 * Retirement guard: the status dialog's in-modal failure acknowledgments.
 *
 * StatusDialogBody, its row acknowledgment cells (FAILURE_ACK, SWEEP_FAILURE_ACK, rowAck) and the mouse-driven row handlers were deleted with the goal HUD. Host toasts still exist, but the modal that needed an in-panel failure cell does not, so the guard pins the dialog module's absence.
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

describe("the status dialog's in-modal failure acknowledgments is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
    await retired("../../src/tui-history.tsx")
  })
})

/**
 * Retirement guard: the workflow signal trail inside the /goal dialog.
 *
 * StatusDialogBody was deleted with the goal HUD, and the dialog's newest-three, newest-first workflow trail went with it. Notices now reach the user only as toasts and attention notifications; the trail's recallable in-dialog history no longer exists.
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

describe("the workflow signal trail inside the /goal dialog is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
  })
})

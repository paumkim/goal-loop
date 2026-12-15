/**
 * Retirement guard: the elsewhere block for foreign live goals.
 *
 * StatusDialogBody was deleted with the goal HUD. The elsewhere block that listed other sessions' live goals (with their slugs, folds and jump targets) went with it; foreign-session notices still reach the user as toasts and attention notifications.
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

describe("the elsewhere block for foreign live goals is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
  })
})

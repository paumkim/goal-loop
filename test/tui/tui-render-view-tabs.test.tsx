/**
 * Retirement guard: the status dialog's view tabs.
 *
 * StatusDialogBody was deleted with the goal HUD, taking the overview/ledger tabs and the in-screen dossier tab with it. The dossier document itself is gone too, so the tab-focus behavior this suite clicked through has no implementation left.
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

describe("the status dialog's view tabs is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
  })
})

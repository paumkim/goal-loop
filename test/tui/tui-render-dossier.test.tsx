/**
 * Retirement guard: the dossier's outline rail and action rows.
 *
 * StatusDialogBody was deleted with the goal HUD, and the dossier outline rail, verify/reach/sign/seal rows and find-in-the-record view went with it. The surviving find helpers in src/core/ui/find.ts are pure and pinned elsewhere.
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

describe("the dossier's outline rail and action rows is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/status-dialog.tsx")
  })
})

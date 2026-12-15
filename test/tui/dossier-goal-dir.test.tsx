/**
 * Retirement guard: the dossier doors' goal-directory resolution.
 *
 * src/tui/actions.ts was deleted with the goal HUD: the dossier copy/save doors, attest and index commands no longer exist, so the rule that they resolve the goal's directory rather than process.cwd() has no action left to pin.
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

describe("the dossier doors' goal-directory resolution is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/tui/actions.ts")
  })
})

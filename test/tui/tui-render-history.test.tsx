/**
 * Retirement guard: the history block and inline why ledger.
 *
 * src/tui-history.tsx was deleted with the goal HUD: the history block, the inline why ledger and the verdict-trail copy control no longer exist. The surviving HUD pill helpers do not paint history, so the guard pins the module's absence.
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

describe("the history block and inline why ledger is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/tui-history.tsx")
  })
})

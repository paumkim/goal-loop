/**
 * Retirement guard: the TUI palette command table.
 *
 * src/tui/keymap.ts was deleted with the goal HUD: the palette commands for hud toggle, copies, dossier actions, status, clear, pin, attest and index no longer exist. The stripped TUI registers no keymap layer; the surviving dialog-key factory is covered by its own test.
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

describe("the TUI palette command table is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/tui/keymap.ts")
  })
})

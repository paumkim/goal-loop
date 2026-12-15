/**
 * Retirement guard: the dialog scrollbar chrome.
 *
 * src/core/ui/scrollbar.ts (scrollbarTrackOptions and the host-palette typing) was deleted in the
 * final dead-code sweep: the status dialog and its scrollbox are gone with the goal HUD, so the
 * tone selection and the drag/page grammar this suite pinned through the real opentui event
 * pipeline have no renderer left to drive.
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

describe("the dialog scrollbar chrome is retired", () => {
  test("the deleted module can no longer be imported", async () => {
    await retired("../../src/core/ui/scrollbar.ts")
  })
})

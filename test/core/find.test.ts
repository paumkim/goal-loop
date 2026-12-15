/**
 * Retirement guard for find-in-record.
 *
 * `src/core/ui/find.ts` was the dossier tab's live spotlight: literal case-insensitive matching,
 * segment tiling and match labels. The judge-driven goal runtime and its dossier tab were
 * retired when `/goal` became the host's native command, so the module was deleted with the
 * goal-era TUI helpers. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("find-in-record is retired", () => {
  test("find can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "ui", "find.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

/**
 * Retirement guard for the dossier view-model.
 *
 * `src/core/evidence/dossier-view.ts` classified a dossier's lines into the kinds behind the
 * dialog's `dossier` view. The judge-driven goal runtime and its TUI dialog were retired when
 * `/goal` became the host's native command, so the module was deleted with the rest of
 * `src/core/evidence/`. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier view-model is retired", () => {
  test("dossier-view can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier-view.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

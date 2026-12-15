/**
 * Retirement guard for the dossier outline.
 *
 * `src/core/evidence/dossier-outline.ts` sliced a rendered dossier into the sections behind the
 * dialog's outline rail. The judge-driven goal runtime and its TUI dialog were retired when
 * `/goal` became the host's native command, so the module was deleted with the rest of
 * `src/core/evidence/`. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier outline is retired", () => {
  test("dossier-outline can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier-outline.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

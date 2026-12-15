/**
 * Retirement guard for the dossier index.
 *
 * `src/core/evidence/dossier-index.ts` inventoried exported dossier artifacts, hashing their
 * exact bytes and writing the index the `goal.dossier.index` palette command showed. The
 * judge-driven goal runtime and its palette surfaces were retired when `/goal` became the
 * host's native command, so the module was deleted with the rest of `src/core/evidence/`. The
 * specifier is held in a variable so neither the bundler nor the type checker resolves it at
 * build time: the check is the runtime resolution itself, so restoring the module turns the
 * guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier index is retired", () => {
  test("dossier-index can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier-index.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

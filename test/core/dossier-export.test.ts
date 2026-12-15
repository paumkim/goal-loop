/**
 * Retirement guard for dossier export.
 *
 * `src/core/evidence/dossier-export.ts` wrote a rendered dossier to disk under its stamped name,
 * retrying with collision suffixes. It fed the dossier artifact of the judge-driven goal runtime,
 * which was retired when `/goal` became the host's native command, so the module was deleted
 * with the rest of `src/core/evidence/`. The specifier is held in a variable so neither the
 * bundler nor the type checker resolves it at build time: the check is the runtime resolution
 * itself, so restoring the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier export is retired", () => {
  test("dossier-export can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier-export.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

/**
 * Retirement guard for the plain-goal dossier rendering.
 *
 * `src/core/evidence/dossier.ts` built the dossier document for a goal record, including the
 * plain `/goal` shape pinned here. The judge-driven goal runtime was retired when `/goal`
 * became the host's native command, so the whole builder was deleted with the rest of
 * `src/core/evidence/`. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("plain-goal dossier rendering is retired", () => {
  test("dossier can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

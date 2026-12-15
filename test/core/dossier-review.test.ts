/**
 * Retirement guard for dossier review.
 *
 * `src/core/evidence/dossier-review.ts` produced the `goal.dossier.review` artifact: a record's
 * own bytes plus an appendix answering whether its quoted shas were verifiable, reachable and
 * under seal. The judge-driven goal runtime and its palette commands were retired when `/goal`
 * became the host's native command, so the module was deleted with the rest of
 * `src/core/evidence/`. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier review is retired", () => {
  test("dossier-review can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier-review.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

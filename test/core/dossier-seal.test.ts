/**
 * Retirement guard for the sealed dossier.
 *
 * `src/core/evidence/dossier-seal.ts` produced the `goal.dossier.seal` artifact: a record's own
 * bytes plus an appendix sealing the shas it quotes behind the three injected probes. The
 * judge-driven goal runtime and its palette commands were retired when `/goal` became the
 * host's native command, so the module was deleted with the rest of `src/core/evidence/`. The
 * specifier is held in a variable so neither the bundler nor the type checker resolves it at
 * build time: the check is the runtime resolution itself, so restoring the module turns the
 * guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier sealing is retired", () => {
  test("dossier-seal can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier-seal.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

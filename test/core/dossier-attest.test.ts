/**
 * Retirement guard for the sealed-dossier attestation helpers.
 *
 * `src/core/evidence/dossier-attest.ts` parsed the attestation appendix of a sealed dossier and
 * re-probed the recorded shas against the repository to answer whether the file still attested
 * true. Sealing and attesting existed only for the judge-driven goal runtime, which was retired
 * when `/goal` became the host's native command, so the module went with the rest of
 * `src/core/evidence/`. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier attestation is retired", () => {
  test("dossier-attest can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier-attest.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

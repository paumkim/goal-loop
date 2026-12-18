/**
 * Retirement guard for the record-on-trial probe.
 *
 * `src/core/evidence/verify-record.ts` checked whether the shas a record quotes still resolve,
 * feeding the dossier tab's verify row and the `goal.dossier.verify` palette twin; it leaned on
 * `conditionCellOf` from the dossier builder. The judge-driven goal runtime was retired when
 * `/goal` became the host's native command, so both modules were deleted with the rest of
 * `src/core/evidence/`. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("verify record is retired", () => {
  test("verify-record can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "verify-record.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

/**
 * Retirement guard for the record-under-seal probe.
 *
 * `src/core/evidence/sign-record.ts` attested whether the shas a record quotes are under seal,
 * feeding the dossier tab's sign row and the `goal.dossier.sign` palette twin. The judge-driven
 * goal runtime was retired when `/goal` became the host's native command, so the module was
 * deleted with the rest of `src/core/evidence/`. The specifier is held in a variable so
 * neither the bundler nor the type checker resolves it at build time: the check is the runtime
 * resolution itself, so restoring the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("sign record is retired", () => {
  test("sign-record can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "sign-record.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

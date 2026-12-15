/**
 * Retirement guard for the reach probe.
 *
 * `src/core/evidence/reach-record.ts` answered whether the shas a record quotes are reachable
 * from the current branch, feeding the dossier tab's reach row and the `goal.dossier.reach`
 * palette twin. The judge-driven goal runtime was retired when `/goal` became the host's
 * native command, so the module was deleted with the rest of `src/core/evidence/`. The
 * specifier is held in a variable so neither the bundler nor the type checker resolves it at
 * build time: the check is the runtime resolution itself, so restoring the module turns the
 * guard red.
 */
import { describe, expect, test } from "bun:test"

describe("reach record is retired", () => {
  test("reach-record can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "reach-record.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

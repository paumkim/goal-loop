/**
 * Retirement guard for the dossier document builder.
 *
 * `src/core/evidence/dossier.ts` rendered the goal record into the dossier markdown and owned
 * its shared formatting helpers (`buildLoopDossier`, `fenceBlock`, `fileStampOf`, `inlineCode`,
 * `isoOf`, `quote`, `recordStatusCell`, `shortSha`, `stampOf`, `GAP`), which the export, index,
 * review and seal artifacts reused. The judge-driven goal runtime was retired when `/goal`
 * became the host's native command, so the module was deleted with the rest of
 * `src/core/evidence/`. The specifier is held in a variable so neither the bundler nor the type
 * checker resolves it at build time: the check is the runtime resolution itself, so restoring
 * the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("dossier builder is retired", () => {
  test("dossier can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "evidence", "dossier.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})

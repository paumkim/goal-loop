/**
 * Source-level guard for the one user-facing error surface in the server plugin: the background
 * update-check notice. Before the fix it interpolated the raw thrown system string into a notice the
 * user sees; the plain-language formatter must be used instead.
 *
 * The implementation moved to src/plugin/commands.ts in the reorg; src/index.ts is only a re-export
 * facade. Pin the implementation, not the facade's doc comment, so a regression in the real notice
 * cannot pass CI.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("../src/plugin/commands.ts", import.meta.url), "utf8")
// Comments must not be able to satisfy a source-level assertion.
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

describe("plugin update-check user-facing error surface", () => {
  test("the update-check failure notice does not embed a raw thrown system string", () => {
    expect(code).not.toMatch(/Update check failed: \$\{error instanceof Error \? error\.message : String\(error\)\}/)
  })

  test("the update-check failure notice uses the shared plain-language formatter with operation context", () => {
    expect(code).toContain('from "../tui-error.ts"')
    expect(code).toContain("Could not check for updates. ${userFacingError(error)}")
  })
})

/**
 * Source-level guard for the one user-facing error surface in the server plugin: the background
 * update-check notice. Before the fix it interpolated the raw thrown system string into a notice the
 * user sees; the plain-language formatter must be used instead.
 *
 * The implementation lives in src/plugin/goal-loop/bare.ts (the loop's own folder); the registration
 * facade src/plugin/commands.ts and src/index.ts are only re-exports. Pin the implementation, not a
 * facade's doc comment, so a regression in the real notice cannot pass CI.
 *
 * Formally kept pin (residual-src-read-test-pins): the bare-handler wording is pinned here
 * because `cliUpdate` is hard-imported with no injection seam, so the failure notice cannot
 * be driven behaviorally.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("../../src/plugin/goal-loop/bare.ts", import.meta.url), "utf8")
// Comments must not be able to satisfy a source-level assertion.
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

describe("plugin update-check user-facing error surface", () => {
  test("the update-check failure notice does not embed a raw thrown system string", () => {
    expect(code).not.toMatch(/Update check failed: \$\{error instanceof Error \? error\.message : String\(error\)\}/)
  })

  test("the update-check failure notice uses the shared plain-language formatter with operation context", () => {
    expect(code).toContain('from "../../tui/error.ts"')
    expect(code).toContain("Could not check for updates. ${userFacingError(error)}")
  })
})

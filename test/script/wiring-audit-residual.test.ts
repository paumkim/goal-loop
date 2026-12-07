/**
 * The src-read migrations moved several test files' mechanical invariants into
 * `script/gate/wiring-audit.ts`. Those checks are the only guard for absence/count invariants no
 * behavioral test can red on, so pin that they exist and pass: a later edit that drops a check
 * would otherwise silently shrink the audit with the gate still green.
 */
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

/** Checks migrated from the deleted src-read test pins; each name is a contract. */
const MIGRATED_CHECKS = [
  "retired-headless-symbols-absent",
  "retired-legacy-loop-symbols-absent",
  "retired-identifier-vocabulary-absent",
  "legacy-product-names-absent",
  "evaluator-wiring-present",
  "loop-admission-wiring",
  "tui-error-surface-guards",
  "harness-dispatch-single-owner",
  "retired-wake-guard-absent",
] as const

describe("wiring-audit residual src-read migration", () => {
  test("every migrated check exists and passes", () => {
    const output = execFileSync(process.execPath, ["script/gate/wiring-audit.ts"], { cwd: ROOT, encoding: "utf8" })
    for (const id of MIGRATED_CHECKS) {
      expect(output, id).toMatch(new RegExp(`^PASS\\s+${id}\\s`, "m"))
    }
    expect(output).not.toMatch(/^FAIL/m)
  })
})

/**
 * docs/harness-providers.md is the record agents and users follow to arm a
 * hook-mode goal and to understand what the Stop hook does at the cap. Two
 * claims drifted from the implementation:
 *   1. Hook-mode arming was documented as `harness goal --harness <id> --arm
 *      "<condition>"`; the real CLI has a separate `arm` subcommand and `goal`
 *      is the stateless Tier C driver (`packages/harness/src/cli.ts`).
 *   2. The cap was described as clearing state; the hook actually persists
 *      `paused` at the cap (`packages/harness/src/hook.ts`), while only
 *      `met`/`impossible` clear state.
 * These pins fail on the stale wording and pass only with both corrected.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const DOC = readFileSync(join(ROOT, "docs", "harness-providers.md"), "utf8")

describe("harness-providers doc accuracy", () => {
  test("hook mode uses the real `harness arm` subcommand, not a --arm flag on goal", () => {
    const hookLine = DOC.split(/\r?\n/).find((line) => line.startsWith("- **Hook mode**")) ?? ""
    expect(hookLine).toContain('harness arm --harness <id> "<condition>"')
    expect(hookLine).not.toContain("--arm")
  })

  test("the cap pauses the goal; only met/impossible clear state", () => {
    expect(DOC).toContain("cap (goal paused)")
    expect(DOC).not.toContain("`met`/`impossible`/cap (state cleared)")
  })

  test("the run-state section names the commands, both markers, and the no-uninstall contract", () => {
    expect(DOC).toContain("## Stopping goal-loop without uninstalling")
    expect(DOC).toContain("goal-loop stop")
    expect(DOC).toContain("goal-loop start")
    expect(DOC).toContain("$XDG_CONFIG_HOME/goal-loop/stopped")
    expect(DOC).toContain("<project>/.goal-loop/stopped")
    expect(DOC).toContain("start/stop never edit config")
  })
})

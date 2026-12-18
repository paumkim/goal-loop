/**
 * Retirement guard for the harness idle-wake judge suppression.
 *
 * `src/harness.ts` carried `createHarness`, whose `nativeVerdict` path refused to summon a judge for
 * an idle parent woken only by a delegated child's report. It was deleted with the goal runtime and
 * judge agents when goal-loop retired its own goal machinery: `/goal` is the host's native command
 * now, and the surviving work loop runs through the plugin's work watcher. The module must stay
 * gone; if it returns, repurpose this file onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/harness.ts"

describe("harness idle-wake judge suppression is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})

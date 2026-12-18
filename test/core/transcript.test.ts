/**
 * Retirement guard for the judge transcript renderer.
 *
 * `src/core/judging/transcript.ts` carried `renderTranscript` (tool-output tails, failed tools,
 * budgeted newest-first rendering) plus the parent-summary helpers. It was deleted with the goal
 * runtime and judge agents when goal-loop retired its own goal machinery: `/goal` is the host's
 * native command now. The module must stay gone; if it returns, repurpose this file onto its real
 * coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/transcript.ts"

describe("judge transcript renderer is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})

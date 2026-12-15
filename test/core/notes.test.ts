/**
 * Retirement guard for the goal-note and goal-grammar context hooks.
 *
 * `src/core/prompts.ts` carried `isGoalNoteMessage`, `stripGoalNotes`, `isGoalInstructionMessage`,
 * `stripGoalContext`, `carriesGoalGrammar`, the evaluation matchers and `backgroundResultIDs`:
 * the grammar that kept end-of-record notes and stale goal instructions out of later turns. It was
 * deleted with the goal runtime when goal-loop retired its own goal machinery: `/goal` is the
 * host's native command now. The module must stay gone; if it returns, repurpose this file onto its
 * real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/prompts.ts"

describe("goal-note context grammar is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})

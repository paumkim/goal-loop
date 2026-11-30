/**
 * `buildLoopDossier` kept its name but lost every loop-only section. A plain `/goal` record should
 * render exactly the four surviving sections, in order, with no objective/iteration/compact/re-anchor
 * heading — the dossier is record bookkeeping, not a plan for the next loop activation.
 */
import { describe, expect, test } from "bun:test"
import type { GoalSnapshot, UsageSnapshot } from "../../src/core/foundation/types.ts"
import { buildLoopDossier } from "../../src/core/evidence/dossier.ts"

const now = 1_800_000_000_000
const zero: UsageSnapshot = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

const plainGoal = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal_plain_dossier",
  sessionID: "ses_secret_should_not_render",
  directory: "/repo",
  condition: "make the verifier pass at the current HEAD",
  status: "active",
  reason: "not met: one required check still fails",
  setAt: now - 1000 * 60 * 30,
  startedAt: now - 1000 * 60 * 30,
  turns: 3,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: zero,
  history: [
    { turn: 1, verdict: "not_met", reason: "test red", at: now - 1000 * 60 * 20, toolCalls: 7 },
    { turn: 2, verdict: "not_met", reason: "still red", at: now - 1000 * 60 * 10, toolCalls: 4 },
    { turn: 3, verdict: "met", reason: "green at HEAD", at: now - 1000 * 60, toolCalls: 2 },
  ],
  elapsedMs: 1000 * 60 * 30,
  evaluating: false,
  waiting: false,
  contextSize: 42_000,
  ...overrides,
})

const RETIRED_HEADINGS = [
  "## Objective",
  "## Completed iterations",
  "## Iterations",
  "## Loop",
  "## Compact",
  "## Re-anchor",
] as const

describe("dossier sections for a plain /goal", () => {
  test("emits the four surviving sections in order", () => {
    const doc = buildLoopDossier(plainGoal(), now)
    expect(doc).toContain("# Goal dossier")
    const headings = ["## Condition", "## Status", "## Verdict trail", "## Verify gate"].map((heading) => doc.indexOf(heading))
    for (const [index, position] of headings.entries()) {
      expect(position, `missing section ${index}`).toBeGreaterThan(-1)
      if (index > 0) expect(position, `section ${index} is out of order`).toBeGreaterThan(headings[index - 1]!)
    }
    expect(doc).toContain("make the verifier pass")
    expect(doc).toContain("## Verdict trail (3 evaluated turns)")
    expect(doc).toContain("Tallies: met 1 · not_met 2 · impossible 0")
  })

  test("no objective/iteration/compact/re-anchor heading survives", () => {
    const doc = buildLoopDossier(plainGoal(), now)
    for (const heading of RETIRED_HEADINGS) {
      expect(doc.includes(heading), `dossier still renders ${heading}`).toBe(false)
    }
    expect(doc).not.toContain("Iteration ")
    expect(doc).not.toContain("re-anchor")
    expect(doc).not.toContain("ses_secret_should_not_render")
  })

  test("a fresh plain /goal with no verdicts still renders the same four sections", () => {
    const doc = buildLoopDossier(plainGoal({ history: [], turns: 0 }), now)
    expect(doc).toContain("## Condition")
    expect(doc).toContain("## Status")
    expect(doc).toContain("## Verdict trail (0 evaluated turns)")
    expect(doc).toContain("No turns have been evaluated yet.")
    expect(doc).toContain("## Verify gate")
    for (const heading of RETIRED_HEADINGS) expect(doc.includes(heading)).toBe(false)
  })
})

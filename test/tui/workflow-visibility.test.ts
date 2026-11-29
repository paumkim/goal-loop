/**
 * Focused tests for the workflow visibility surface: the pure model that turns already-persisted
 * snapshot fields into visible judge/children/steer/compact/verify rows. The full-frame snapshots
 * cover the painted result; these pin the data contract and the ASCII demotion without a renderer.
 */
import { describe, expect, test } from "bun:test"
import { activityWord, flowBadge, workflowRows } from "../../src/hud/index.ts"
import type { GoalSnapshot } from "../../src/core/types.ts"

const goal = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal_workflow",
  sessionID: "ses_workflow",
  directory: "/tmp/workflow",
  condition: "make the workflow visible",
  status: "active",
  setAt: 0,
  startedAt: 0,
  turns: 4,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [],
  elapsedMs: 60_000,
  evaluating: false,
  waiting: false,
  ...overrides,
})

describe("workflowRows — hidden state becomes visible", () => {
  test("an ordinary goal paints nothing, so existing frames stay byte-identical", () => {
    expect(workflowRows(goal())).toEqual([])
    expect(flowBadge(goal())).toBeUndefined()
  })

  test("a pending post-turn step names its phase, turn and tool count", () => {
    const rows = workflowRows(goal({ pendingEvaluation: { turn: 7, tools: 12, condition: "make the workflow visible", phase: "continue", at: 1 } }))
    expect(rows.find((row) => row.label === "judge")?.text).toBe("continue pending · turn 7 · 12 tools")
  })

  test("delegated children are named with a count instead of a bare wait", () => {
    const rows = workflowRows(goal({ waiting: true, waitingSubagents: 3 }))
    expect(rows.find((row) => row.label === "children")?.text).toBe("3 subagents holding evaluation")
    expect(activityWord(goal({ waiting: true, waitingSubagents: 3 }))).toBe("waiting for 3 subagents")
  })

  test("a queued steer and compact backoff are surfaced", () => {
    const rows = workflowRows(goal({
      queued: true,
      loopCompact: { requestedAt: 0, iteration: 3, misses: 2 },
    }))
    expect(rows.find((row) => row.label === "steer")?.text).toBe("wake queued in the host inbox")
    expect(rows.find((row) => row.label === "compact")?.text).toBe("2 miss× · iteration 3")
  })

  test("the verification matrix reports its real coverage, not a guessed pass", () => {
    const rows = workflowRows(goal({
      lastVerification: { profile: "default", broadGoal: false, pass: false, checks: [], missing: ["wiring-audit"], at: 1 },
    }))
    expect(rows.find((row) => row.label === "verify")?.text).toBe("0/0 checks")
    expect(rows.find((row) => row.label === "verify")?.tone).toBe("warning")
  })

  test("ASCII mode demotes glyphs and the badge stays one bounded line", () => {
    const busy = goal({
      evaluating: true,
      queued: true,
      waitingSubagents: 2,
      waiting: true,
      loopCompact: { requestedAt: 0, iteration: 2, misses: 1 },
    })
    const badge = flowBadge(busy, true)
    expect(badge).toContain("judge")
    expect(badge).toContain("children")
    expect(badge).toContain("steer")
    expect(badge).toContain("compact")
    expect(badge).not.toContain("◆")
    expect(badge).not.toContain("· judge") // ascii joins with " | "
    expect(badge!.split(" | ").length).toBe(4)
  })
})

describe("activityWord — one wait wording at every zoom level", () => {
  test("judge, steer and stuck states keep their short words", () => {
    expect(activityWord(goal({ evaluating: true }))).toBe("checking")
    expect(activityWord(goal({ queued: true }))).toBe("queued")
    expect(activityWord(goal({ retries: 3 }))).toBe("stuck")
    expect(activityWord(goal())).toBe("active")
  })

  test("an unknown child count stays honestly 'waiting'", () => {
    expect(activityWord(goal({ waiting: true }))).toBe("waiting")
    expect(activityWord(goal({ waiting: true, waitingSubagents: 1 }))).toBe("waiting for subagent")
  })
})

/**
 * Retirement guard for the old prompt facade.
 *
 * `src/core/prompts.ts` and `src/core/prompts/index.ts` used to re-export the whole judge-driven
 * loop contract: loop continuation/re-anchor blocks, next-goal planners, their NO_GAP /
 * LOOP_COMPLETE sentinels, context summarisers and history blocks. The goal runtime and judge
 * agents were retired (`/goal` is the host's native command now), and only the small prompt
 * modules that the work loop and messaging still use survive: `shared.ts` (wake/checkpoint
 * helpers), `policy.ts` (coordinator flow), `messaging.ts` and `tool-claim.ts`. This file pins
 * that none of the retired builders reappear in those tables, and exercises the live shapes so
 * the guard is not satisfied by an empty module.
 */
import { describe, expect, test } from "bun:test"
import * as Shared from "../../src/core/prompts/shared.ts"
import * as Policy from "../../src/core/prompts/policy.ts"
import * as Messaging from "../../src/core/prompts/messaging.ts"
import * as ToolClaim from "../../src/core/prompts/tool-claim.ts"

const RETIRED_BUILDERS = [
  "summarizeInSession",
  "summarizeIndependently",
  "loopContinuation",
  "loopReanchor",
  "nextGoalInSession",
  "nextGoalIndependently",
  "parseNextCondition",
  "LOOP_COMPLETE",
  "isLoopComplete",
  "NO_GAP",
  "isNoGapSentinel",
  // The singular first-id key: production dedupes by the whole backgroundResultIDs set, so a
  // first-id-only key would hide every child added by a later merge (see mirror.ts).
  "backgroundResultID",
] as const

const SURVIVING_TABLES = [
  ["prompts/shared.ts", Shared],
  ["prompts/policy.ts", Policy],
  ["prompts/messaging.ts", Messaging],
  ["prompts/tool-claim.ts", ToolClaim],
] as const

describe("retired prompt builders are not exported", () => {
  test("every surviving prompt module exposes no retired builder", () => {
    for (const [label, table] of SURVIVING_TABLES) {
      const exported = Object.keys(table)
      expect(exported.length, `${label} must still export its live surface`).toBeGreaterThan(0)
      for (const name of RETIRED_BUILDERS) expect(exported, `${label} exports ${name}`).not.toContain(name)
    }
  })

  test("the re-anchor history window is not exported", () => {
    // loopReanchor is a retired builder; its window constant must not survive as a live-looking knob.
    expect("REANCHOR_HISTORY_INJECT_LIMIT" in Shared).toBe(false)
  })
})

describe("surviving prompt shapes", () => {
  test("shared keeps the work-wake marker and checkpoint helpers", () => {
    expect(Shared.WORK_WAKE_PREFIX).toBe("Work loop wake:")
    expect(Shared.WORK_RETRY_WAKE_PREFIX).toBe("Work loop retry wake:")
    expect(typeof Shared.sliceFromLastWorkWake).toBe("function")
    expect(typeof Shared.trimCheckpointRecent).toBe("function")
    expect(typeof Shared.isCompactionCheckpoint).toBe("function")
  })

  test("policy renders the coordinator flow and standing approvals", () => {
    const flow = Policy.coordinatorFlow({ state: "coordinator", branch: "dev", reason: "test", coordinatorBin: "/bin/coordinator", worktreeDir: "worktree" })
    expect(flow).toContain("claim <goal-slug>")
    expect(flow).toContain("land --wait")
    expect(Policy.standingApprovalsBlock(["push to the release branch"])).toContain("- push to the release branch")
  })

  test("messaging and tool-claim keep their live helpers", () => {
    expect(typeof Messaging.carriesAgentMessage).toBe("function")
    expect(typeof Messaging.formatMessageWake).toBe("function")
    expect(typeof ToolClaim.toolAvailabilityNudge).toBe("function")
    expect(ToolClaim.toolAvailabilityNudge([{ role: "assistant", text: "goal_msg_send isn't available here" }])).toContain("goal_msg_send is still available")
    expect(ToolClaim.toolAvailabilityNudge([{ role: "assistant", text: "all good" }])).toBeUndefined()
  })
})

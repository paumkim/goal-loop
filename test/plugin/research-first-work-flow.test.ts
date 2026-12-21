import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WORK_RETRY_WAKE_PREFIX, WORK_WAKE_PREFIX } from "../../src/core/prompts/shared.ts"
import { researchFirstFlow } from "../../src/plugin/goal-loop/flows/research-first/index.ts"
import { maintainFlow } from "../../src/plugin/goal-loop/flows/maintain/index.ts"
import { researchFirstText } from "../../src/plugin/goal-loop/research-prompt.ts"
import { workFlowFromKey, workFlowKey } from "../../src/plugin/goal-loop/work-flow-report.ts"
import { resolveWorkFlowForProject } from "../../src/plugin/goal-loop/work-flow-resolve.ts"
import { applyFlowFallback, handleWorkReport, type WorkReportState } from "../../src/plugin/goal-loop/work-report.ts"
import { EMPTY_MODEL_HEALTH } from "../../src/plugin/goal-loop/work-model.ts"

const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})

function project(config: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "goal-research-flow-"))
  scratchDirs.push(root)
  const directory = join(root, ".goal-loop", "coordinator")
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, "config.json"), JSON.stringify(config))
  return root
}

describe("research-first work flow", () => {
  test("starts read-only, keeps research retries read-only, and delegates implementation wakes", () => {
    expect(researchFirstFlow.workStartText("ses_1")).toBe(researchFirstText())
    expect(researchFirstFlow.workStartText("ses_1", { legacyCleanup: false })).toContain(maintainFlow.workStartText("ses_1", { legacyCleanup: false }))
    expect(researchFirstFlow.workRetryText("ses_1")).toContain(WORK_RETRY_WAKE_PREFIX)
    expect(researchFirstFlow.workRetryText("ses_1")).toContain(researchFirstText())
    expect(researchFirstFlow.workRetryWakeText("ses_1")).toContain(researchFirstText())
    expect(researchFirstFlow.workRetryWakeText("ses_1")).toContain(WORK_WAKE_PREFIX)
    expect(researchFirstFlow.workRetryWakeText("ses_1")).not.toContain(WORK_RETRY_WAKE_PREFIX)
    expect(researchFirstFlow.workWakeText("ses_1")).toBe(maintainFlow.workWakeText("ses_1"))
    expect(researchFirstFlow.workWakeText("ses_1")).toContain("open research backlog items go first")
    expect(researchFirstFlow.workWakeText("ses_1")).toContain("mark the item done with evidence")
    expect(researchFirstFlow.workRecap()).toBe(maintainFlow.workRecap())
  })

  test("keeps implementation retries on maintain until a fresh manual arm", () => {
    const state: WorkReportState = {
      reportSeen: false,
      idleSince: undefined,
      health: EMPTY_MODEL_HEALTH,
      exhaustedStreak: 0,
      blockedReportStreak: 0,
      flow: researchFirstFlow,
    }
    const deps = {
      flow: researchFirstFlow,
      belt: undefined,
      now: () => 0,
      idleMs: 60_000,
      notify: () => {},
      log: { warn: () => {} },
      onWiringError: () => {},
    }

    handleWorkReport("ses_1", state, "research finding", deps)
    expect(state.flowFallback).toEqual({ fromKey: "research-first", to: maintainFlow })
    expect(applyFlowFallback(state, researchFirstFlow)).toBe(maintainFlow)

    state.flow = maintainFlow
    handleWorkReport("ses_1", state, "implementation complete", deps)
    expect(state.flowFallback).toEqual({ fromKey: "research-first", to: maintainFlow })
    expect(applyFlowFallback(state, researchFirstFlow)).toBe(maintainFlow)
  })

  test("has a durable flow identity", () => {
    expect(workFlowKey(researchFirstFlow)).toBe("research-first")
    expect(workFlowFromKey("research-first")).toBe(researchFirstFlow)
  })

  test("resolves the nested and flat project configuration", () => {
    const nested = project({ work: { flow: "research-first" } })
    const flat = project({ workFlow: "research-first" })
    expect(resolveWorkFlowForProject(nested)).toBe(researchFirstFlow)
    expect(resolveWorkFlowForProject(flat)).toBe(researchFirstFlow)
  })
})

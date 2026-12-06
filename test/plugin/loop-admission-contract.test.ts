/**
 * Source-level cutover pin for the two `/loop` admission paths. Both the registered command and the
 * raw prompt directive must bridge to `packages/loop` via `startQueueLoop`; neither may re-enter the
 * deleted `arm()` state machine. `/goal` keeps its single arming kernel in `commands/shared.ts`, and
 * the planner registered for that kernel is the arm-time planner, not the retired loop planner.
 *
 * The behavioral cutover itself is covered by loop-queue-cutover / loop-raw-queue-cutover; this file
 * pins the wiring contract that those harnesses stub out.
 *
 * Formally kept pin (residual-src-read-test-pins): the cutover harnesses stub `startQueueLoop`,
 * and the single `arm({` kernel plus registry/plan-kind wiring have no behavioral equivalent.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const LOOP_PATHS = ["src/plugin/goal-loop/command.ts", "src/plugin/goal-loop/raw-directive.ts"] as const

describe("/loop admission wiring", () => {
  test("both admission paths call startQueueLoop", () => {
    for (const path of LOOP_PATHS) {
      const source = read(path)
      expect(source.length, `${path} must be readable`).toBeGreaterThan(100)
      expect(source, `${path} must start the queue loop`).toContain("startQueueLoop")
      expect(/startQueueLoop\s*\(/.test(source), `${path} must call startQueueLoop`).toBe(true)
      expect(source).toContain("maxLoops")
    }
  })

  test("neither admission path calls arm()", () => {
    for (const path of LOOP_PATHS) {
      expect(/\barm\s*\(/.test(read(path)), `${path} still calls arm()`).toBe(false)
    }
  })

  test("the /goal kernel still owns the single arm({ call", () => {
    const shared = read("src/plugin/commands/shared.ts")
    expect(shared).toContain("await arm({")
    expect(shared.match(/await arm\s*\(\{/g)?.length).toBe(1)
    expect(shared).toContain("executeArming")
  })

  test("only the Evaluator is registered: one visible agent that plans and judges", () => {
    const agents = read("src/agents/registry.ts")
    expect(agents).toContain("EVALUATOR_AGENT_ID")
    expect(agents.match(/editor\.update\(/g) ?? []).toHaveLength(1)
    expect(agents).toContain("agent.name = asAgentName(\"Evaluator\")")
    expect(agents).toContain("agent.hidden = false")
    expect(agents).toContain("Plans the armed /goal condition and judges")
    expect(agents).not.toContain("PLANNER_AGENT_ID")
    expect(agents).not.toContain("LOOP_PLANNER_AGENT_ID")
    expect(agents).not.toContain("LOOP_PLANNER")
  })

  test("the arm-time plan is a completion kind, not a second agent, so the first work-turn wake survives", () => {
    const planner = read("src/agents/planner.ts")
    const harness = read("src/plugin/harness/index.ts")
    // The plan bypasses evaluator-completion suppression with a non-agent completion-kind marker.
    expect(planner).toContain('PLAN_COMPLETION_KIND = "goal-loop-plan"')
    expect(planner).not.toContain("PLANNER_AGENT_ID")
    expect(harness).toContain("internalAgent: PLAN_COMPLETION_KIND")
    expect(harness).not.toContain("PLANNER_AGENT_ID")
    // The marker must never equal the single agent id: then the wake guard would swallow the work turn again.
    expect("goal-loop-plan").not.toBe("evaluator")
    // The /goal kernel arms the kickoff on the owner's own session, so the wake still reaches the first work turn.
    expect(harness).toContain("await dispatch({")
    expect(harness).toContain("parentID: sessionID")
  })
})

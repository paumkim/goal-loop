/**
 * Behavioral admission contract for the two `/loop` paths and the `/goal` kernel. Both `/loop`
 * entry points must bridge to `startQueueLoop` with the configured `maxLoops`; neither receives an
 * `arm` dependency at all, so neither can re-enter the deleted `arm()` state machine. `/goal` keeps
 * its single arming kernel (`executeArming`): a `set` body goes to `arm` exactly once, control
 * commands go to the controller and never arm. Registration is captured behaviorally: exactly one
 * visible Evaluator agent is updated, and the arm-time plan runs on its reused child tagged with
 * the plan completion kind — never a second agent id.
 *
 * Exhaustiveness that no harness can enumerate (the single `await arm({` call site, the retired
 * planner identifiers) stays mechanical in the wiring-audit gate (`loop-admission-wiring`).
 */
import { describe, expect, test } from "bun:test"
import { PLAN_COMPLETION_KIND } from "../../src/agents/planner.ts"
import { EVALUATOR_AGENT_ID } from "../../src/agents/evaluator.ts"
import { registerAgentTransform } from "../../src/agents/registry.ts"
import { executeArming } from "../../src/plugin/commands/shared.ts"
import { executeGoalLoopCommand } from "../../src/plugin/goal-loop/command.ts"
import { handleGoalLoopDirective } from "../../src/plugin/goal-loop/raw-directive.ts"
import { createHarness } from "../../src/harness.ts"

const commandDeps = (capture: { starts: unknown[]; notices: unknown[]; cleared: string[]; tooLong?: Array<[string, number, number]>; stopped?: string[]; bare?: string[] }, maxConditionChars?: number, nestedHeadless = false) =>
  ({
    ctx: { location: { directory: "/tmp/proj" } },
    config: { maxLoops: 7, ...(maxConditionChars === undefined ? {} : { maxConditionChars }) },
    nestedHeadless,
    loopDescription: undefined,
    handleBareLoop: async (sessionID: string) => { capture.bare?.push(sessionID); return "status" },
    queueStatus: undefined,
    stopQueueLoop: (sessionID: string) => { capture.stopped?.push(sessionID); return true },
    controller: { clear: (sessionID: string) => { capture.cleared.push(sessionID) }, noteConditionTooLong: (sessionID: string, length: number, limit: number) => { capture.tooLong?.push([sessionID, length, limit]) } },
    emit: { notice: (notice: unknown) => { capture.notices.push(notice) } },
    startQueueLoop: (input: unknown) => {
      capture.starts.push(input)
      return { decision: { reason: "queued goal 1" } }
    },
  }) as never

describe("/loop admission wiring", () => {
  test("the registered command bridges an objective to startQueueLoop with the configured maxLoops", async () => {
    const capture = { starts: [] as unknown[], notices: [] as unknown[], cleared: [] as string[] }
    await executeGoalLoopCommand(
      { sessionID: "ses_1", prompt: { text: "  ship it  " }, delivery: "steer" } as never,
      commandDeps(capture),
    )
    expect(capture.starts).toEqual([{ sessionID: "ses_1", objective: "ship it", cwd: "/tmp/proj", maxLoops: 7 }])
    expect(capture.cleared).toEqual([])
    expect(capture.notices).toEqual([
      { sessionID: "ses_1", kind: "loop", level: "info", title: "goal-loop", message: "Queue loop started — queued goal 1" },
    ])
  })

  test("the registered command's clear word stops the loop and never starts one", async () => {
    const capture = { starts: [] as unknown[], notices: [] as unknown[], cleared: [] as string[] }
    await executeGoalLoopCommand(
      { sessionID: "ses_1", prompt: { text: "clear" }, delivery: "steer" } as never,
      commandDeps(capture),
    )
    expect(capture.starts).toEqual([])
    expect(capture.cleared).toEqual(["ses_1"])
  })

  test("the registered command refuses an over-limit objective with its exact count and never starts", async () => {
    const capture = { starts: [] as unknown[], notices: [] as unknown[], cleared: [] as string[], tooLong: [] as Array<[string, number, number]> }
    await executeGoalLoopCommand(
      { sessionID: "ses_1", prompt: { text: "ship it" }, delivery: "steer" } as never,
      commandDeps(capture, 3),
    )
    expect(capture.starts).toEqual([])
    expect(capture.tooLong).toEqual([["ses_1", 7, 3]])
    expect(capture.notices).toEqual([])
  })

  test("the registered command counts code points, not UTF-16 units, against the limit", async () => {
    // Four astral characters: four code points, eight UTF-16 units — admitted at a limit of five.
    const capture = { starts: [] as unknown[], notices: [] as unknown[], cleared: [] as string[], tooLong: [] as Array<[string, number, number]> }
    await executeGoalLoopCommand(
      { sessionID: "ses_1", prompt: { text: "😀😀😀😀" }, delivery: "steer" } as never,
      commandDeps(capture, 5),
    )
    expect(capture.tooLong).toEqual([])
    expect(capture.starts).toHaveLength(1)
  })

  test("a nested headless worker never starts the registered loop and is told the owner controls it", async () => {
    const capture = { starts: [] as unknown[], notices: [] as unknown[], cleared: [] as string[], stopped: [] as string[] }
    await executeGoalLoopCommand(
      { sessionID: "ses_1", prompt: { text: "ship it" }, delivery: "steer" } as never,
      commandDeps(capture, undefined, true),
    )
    expect(capture.starts).toEqual([])
    expect(capture.cleared).toEqual([])
    expect(capture.stopped).toEqual([])
    expect(capture.notices).toEqual([
      { sessionID: "ses_1", kind: "loop", level: "info", title: "goal-loop", message: "Nested headless worker: loop commands are disabled; the live terminal owner controls the queue." },
    ])
  })

  test("a nested headless clear acknowledges without stopping or clearing the owner's loop", async () => {
    const capture = { starts: [] as unknown[], notices: [] as unknown[], cleared: [] as string[], stopped: [] as string[] }
    await executeGoalLoopCommand(
      { sessionID: "ses_1", prompt: { text: "clear" }, delivery: "steer" } as never,
      commandDeps(capture, undefined, true),
    )
    expect(capture.starts).toEqual([])
    expect(capture.cleared).toEqual([])
    expect(capture.stopped).toEqual([])
    expect(capture.notices).toHaveLength(1)
    expect(capture.notices[0]).toMatchObject({ kind: "loop", message: expect.stringContaining("owner controls the queue") })
  })

  test("a nested headless bare /loop stays read-only status and never starts a loop", async () => {
    const capture = { starts: [] as unknown[], notices: [] as unknown[], cleared: [] as string[], stopped: [] as string[], bare: [] as string[] }
    await executeGoalLoopCommand(
      { sessionID: "ses_1", prompt: { text: "  " }, delivery: "steer" } as never,
      commandDeps(capture, undefined, true),
    )
    expect(capture.bare).toEqual(["ses_1"])
    expect(capture.starts).toEqual([])
    expect(capture.cleared).toEqual([])
    expect(capture.stopped).toEqual([])
  })

  test("the raw prompt directive bridges to the same startQueueLoop with the configured maxLoops", async () => {
    const starts: unknown[] = []
    const event = { sessionID: "ses_1", prompt: { text: "/loop ship it" } }
    const handled = await handleGoalLoopDirective(event, {
      nestedHeadless: false,
      config: { maxLoops: 3, maxConditionChars: 10_000 },
      controller: { clear: () => {}, onUserPrompt: () => {}, noteConditionTooLong: () => {}, noteInvalidLoopCount: () => {} },
      handleBareLoop: async () => "status",
      startQueueLoop: (input: unknown) => {
        starts.push(input)
        return { decision: { reason: "queued goal 1" } }
      },
      stopQueueLoop: () => true,
      ctx: { location: { directory: "/tmp/proj" } },
    } as never)
    expect(handled).toBe(true)
    expect(starts).toEqual([{ sessionID: "ses_1", objective: "ship it", cwd: "/tmp/proj", maxLoops: 3 }])
    expect(event.prompt.text).toContain("Queue loop started for: ship it")
  })

  test("the /goal kernel arms a set body exactly once and never arms a control command", async () => {
    const armed: unknown[] = []
    const commanded: unknown[] = []
    const deps = {
      config: { maxConditionChars: 10_000 },
      nestedHeadless: false,
      controller: { command: async (input: unknown) => { commanded.push(input) } },
      emit: { notice: () => {} },
      arm: async (input: unknown) => {
        armed.push(input)
        return { text: "ship it", status: "active" }
      },
    } as never
    await executeArming({ sessionID: "ses_1", prompt: { text: "ship it" }, delivery: "steer" } as never, deps)
    expect(armed).toHaveLength(1)
    expect(armed[0]).toMatchObject({ sessionID: "ses_1", raw: "ship it", delivery: "steer" })
    expect(commanded).toEqual([])
    await executeArming({ sessionID: "ses_1", prompt: { text: "clear" }, delivery: "steer" } as never, deps)
    expect(armed).toHaveLength(1)
    expect(commanded).toEqual([{ sessionID: "ses_1", text: "clear", delivery: "steer" }])
  })

  test("only the Evaluator is registered: one visible agent that plans and judges", async () => {
    const updates: Array<{ id: string; agent: Record<string, unknown> }> = []
    const editor = {
      update: (id: string, mutate: (agent: Record<string, unknown>) => void) => {
        const agent: Record<string, unknown> = {}
        mutate(agent)
        updates.push({ id, agent })
      },
    }
    await registerAgentTransform({ agent: { transform: async (cb: (e: typeof editor) => void) => { cb(editor) } } } as never)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.id).toBe(EVALUATOR_AGENT_ID)
    expect(updates[0]!.agent).toMatchObject({
      name: "Evaluator",
      hidden: false,
      mode: "subagent",
    })
    expect(String(updates[0]!.agent.description)).toContain("Plans the armed /goal condition and judges")
  })

  test("the arm-time plan is a completion kind on the reused Evaluator child, so the first work-turn wake survives", async () => {
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test; this pin needs the real path.
    try {
      // The marker must never equal the single agent id: then the wake guard would swallow the work turn again.
      expect(PLAN_COMPLETION_KIND).toBe("goal-loop-plan")
      expect(PLAN_COMPLETION_KIND).not.toBe(EVALUATOR_AGENT_ID)
      const created: Array<Record<string, unknown>> = []
      const internal: Array<[string, string]> = []
      const childID = "ses_planner_child"
      const harness = createHarness({
        ctx: {
          location: { directory: "/tmp" },
          session: {
            get: async () => ({ model: { providerID: "provider", id: "model" } }),
            create: async (input: Record<string, unknown>) => {
              created.push(input)
              return { id: childID }
            },
            prompt: async () => {},
          },
          event: {
            subscribe: async function* () {
              yield { type: "session.execution.started", data: { sessionID: childID } }
              yield { type: "session.text.delta", data: { sessionID: childID, delta: "the distilled condition\nSCOPE: code" } }
              yield { type: "session.execution.succeeded", data: { sessionID: childID } }
            },
          },
        },
        log: { info: () => {}, warn: () => {}, error: () => {} },
        lifetime: new AbortController(),
        probe: false,
        nestedHeadless: false,
        controller: () => ({ showPlanning: () => {}, endPlanning: () => {} }),
        background: () => ({ noteInternal: () => {}, internalAgentOf: () => undefined }),
        emit: () => ({ notice: () => {} }),
        noteInternal: (id: string, agent: string) => { internal.push([id, agent]) },
        asEvaluatorError: (value: unknown) => new Error(String(value)),
        settle: async () => {},
        planScopeFor: () => undefined,
        EVALUATION_SUMMARY_CHARS: 4000,
        EVALUATION_SETTLE_MS: 0,
        sleep: async () => {},
      } as never)
      const planned = await harness.planGoal("ses_admission_plan", "raw goal body pasted by a user")
      expect(planned?.text).toBe("the distilled condition")
      // One reused Evaluator child, parented to the owner session — no second agent is created for planning.
      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({ parentID: "ses_admission_plan", agent: EVALUATOR_AGENT_ID })
      // The child is registered internal under the plan completion kind, not the evaluator agent id.
      expect(internal).toEqual([[childID, PLAN_COMPLETION_KIND]])
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    }
  })
})

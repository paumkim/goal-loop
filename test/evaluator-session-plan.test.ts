/** A goal-loop `met` auto-triggers a nested planner child of the evaluator session while the verdict wait is parked. */
import { beforeEach, describe, expect, test } from "bun:test"
import { resolveConfig } from "../src/core/config.ts"
import { EVALUATOR_REPORT_TEMPLATE, GOAL_LOOP_REPORT_TEMPLATE } from "../src/core/evaluator-agent.ts"
import { createHarness, evaluatorChildBySession, plannerChildByEvaluator } from "../src/harness.ts"

const SID = "ses_owner"
const steer = { type: "user", text: "<goal>fix the parser</goal>", metadata: { source: "goal" } }
const parentReport = { type: "assistant", content: [{ type: "text", text: "I fixed the parser and ran the tests" }] }
const verdict = `Condition: fix the parser\nVerdict: met\nEvidence: 12 pass 0 fail\nReason: the tests pass\nNext: none`
const planned = "harden the parser against malformed input"

type HostEvent = { readonly type: string; readonly data: Record<string, unknown> }

function harness(verdictText: string, loopEnabled: boolean, overrides: Record<string, unknown> = {}) {
  const events: HostEvent[] = []
  const waiting = new Set<() => void>()
  const push = (evt: HostEvent) => { events.push(evt); for (const wake of [...waiting]) wake(); waiting.clear() }
  const creations: Array<{ id: string; parentID?: string; agent?: string }> = []
  const prompts: Array<{ sessionID: string; text: string }> = []
  let n = 0
  let evaluatorID = ""
  let plannerID = ""
  const ctx = {
    location: { directory: "/tmp" },
    session: {
      context: async () => [steer, parentReport],
      get: async () => ({ model: { providerID: "opencode", id: "test-model" } }),
      create: async (input: { parentID?: string; agent?: string }) => {
        const id = `ses_child_${++n}`
        creations.push({ id, ...input })
        if (input.agent === "evaluator") evaluatorID = id
        else plannerID = id
        return { id }
      },
      prompt: async (input: { sessionID: string; text: string }) => {
        prompts.push(input)
        const id = input.sessionID
        setImmediate(() => {
          if (id === evaluatorID) {
            push({ type: "session.execution.started", data: { sessionID: id } })
            push({ type: "session.text.delta", data: { sessionID: id, delta: verdictText } })
            push({ type: "session.execution.succeeded", data: { sessionID: id } })
          } else if (id === plannerID) {
            push({ type: "session.execution.started", data: { sessionID: id } })
            push({ type: "session.text.delta", data: { sessionID: id, delta: planned } })
            push({ type: "session.execution.succeeded", data: { sessionID: id } })
          }
        })
      },
    },
    event: {
      subscribe: async function* (opts: { signal: AbortSignal }) {
        let i = 0
        while (!opts.signal.aborted) {
          if (i < events.length) { yield events[i++]!; continue }
          await new Promise<void>((resolve) => { waiting.add(resolve) })
        }
      },
    },
  } as any
  const loopRecord = {
    sessionID: SID,
    status: "active",
    loopEnabled,
    loopObjective: "improve the parser",
    loopIteration: 1,
    loopMaxLoops: 5,
    loopHistory: [],
    ...overrides,
  }
  const controller = {
    activeCondition: () => "fix the parser",
    isActive: async () => false,
    live: () => loopRecord,
  } as any
  const deps = {
    ctx,
    config: resolveConfig({ model: "opencode/test-model" }, {}),
    log: { info() {}, warn() {}, error() {} },
    lifetime: new AbortController(),
    probe: false,
    nestedHeadless: false,
    controller: () => controller,
    background: () => ({ noteInternal() {}, internalAgentOf: () => undefined }),
    emit: () => ({ notice() {} }),
    noteInternal() {},
    asEvaluatorError: (value: unknown) => new Error(String(value)),
    settle: async () => {},
    planScopeFor: () => undefined,
    EVALUATION_SUMMARY_CHARS: 4000,
    EVALUATION_SETTLE_MS: 0,
    sleep: async () => {},
  } as any
  return { h: createHarness(deps), creations, prompts, events }
}

describe("evaluator-session goal-loop auto-plan", () => {
  beforeEach(() => {
    // Module-level child caches survive between tests; a cached evaluator child cannot be driven by this
    // test's fresh event stream, so each case starts with empty caches.
    evaluatorChildBySession.clear()
    plannerChildByEvaluator.clear()
  })
  test("the loop report template is fixed and scoped to the evaluator child", () => {
    expect(GOAL_LOOP_REPORT_TEMPLATE).toContain(EVALUATOR_REPORT_TEMPLATE)
    expect(EVALUATOR_REPORT_TEMPLATE).toContain("Verdict: met | not_met | impossible")
    expect(GOAL_LOOP_REPORT_TEMPLATE).toContain("auto-plans the next goal in this evaluator session")
  })

  test("a loop met verdict auto-spawns a planner child with its own session under the evaluator", async () => {
    const { h, creations, prompts, events } = harness(verdict, true)
    const result = await h.nativeVerdict(SID, new AbortController().signal, 1, true)
    expect(result?.verdict).toBe("met")
    expect((result as { plannedCondition?: string } | undefined)?.plannedCondition).toBe(planned)
    expect(creations).toHaveLength(2)
    expect(creations[0]!.agent).toBe("evaluator")
    // No parent link: the met verdict must stay in the evaluator session, not reach the goal owner.
    expect(creations[0]!.parentID).toBeUndefined()
    expect(creations[1]!.agent).toBe("planner")
    expect(creations[1]!.parentID).toBe(creations[0]!.id)
    // The planner generation really ran before the parked verdict wait delivered its result.
    expect(prompts.map((p) => p.sessionID)).toEqual([creations[0]!.id, creations[1]!.id])
    expect(events.some((e) => e.type === "session.text.delta" && e.data.sessionID === creations[1]!.id)).toBe(true)
    expect(prompts[1]!.text).toContain("1 of 5 required activations")
    expect(prompts[1]!.text).toContain("single plain-text condition line only")
  })

  test("the final iteration closes without spawning a planner child", async () => {
    const { h, creations } = harness(verdict, true, { loopIteration: 5 })
    const result = await h.nativeVerdict(SID, new AbortController().signal, 1, true)
    expect(result?.verdict).toBe("met")
    expect((result as { plannedCondition?: string } | undefined)?.plannedCondition).toBeUndefined()
    expect(creations).toHaveLength(1)
  })

  test("a stale-condition met verdict cannot trigger the auto-plan", async () => {
    const stale = verdict.replace("Condition: fix the parser", "Condition: a different goal")
    const { h, creations } = harness(stale, true)
    await expect(h.nativeVerdict(SID, new AbortController().signal, 1, true)).rejects.toThrow(/stale condition/)
    // One guarded parse decides both the verdict and the auto-hook, so no planner child is spawned for a
    // cached `met` that belongs to another goal.
    expect(creations).toHaveLength(1)
  })

  test("a not_met loop verdict does not spawn a planner child", async () => {
    const { h, creations } = harness(verdict.replace("Verdict: met", "Verdict: not_met"), true)
    const result = await h.nativeVerdict(SID, new AbortController().signal, 1, true)
    expect(result?.verdict).toBe("not_met")
    expect((result as { plannedCondition?: string } | undefined)?.plannedCondition).toBeUndefined()
    expect(creations).toHaveLength(1)
  })

  test("a met verdict on a plain goal does not spawn a planner child", async () => {
    const { h, creations, prompts } = harness(verdict, false)
    const result = await h.nativeVerdict(SID, new AbortController().signal, 1, true)
    expect(result?.verdict).toBe("met")
    expect((result as { plannedCondition?: string } | undefined)?.plannedCondition).toBeUndefined()
    expect(creations).toHaveLength(1)
    expect(prompts).toHaveLength(1)
  })
})

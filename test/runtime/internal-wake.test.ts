/**
 * The evaluator child completes with a host `<subagent>` report that wakes its owner. That wake is plumbing:
 * judging it spawned a second evaluator and a continuation steer after the verdict had already landed. Only that
 * one wake turn is dropped. The loop planner is plumbing too: its next-condition report is captured by the
 * harness for the arm and must never be judged as another goal turn, in either the owner or the evaluator session.
 * The arm-time planner completes before the raw kickoff, so its wake must NOT swallow the first work turn.
 * Worker reports still wake and are judged.
 */
import { describe, expect, test } from "bun:test"
import { createRouter } from "../../src/runtime/events.ts"
import { createHarness, evaluatorChildBySession } from "../../src/harness.ts"

function harness() {
  const calls = { succeeded: [] as string[], started: [] as string[], drained: 0 }
  const internal = new Map<string, string>()
  /** Sessions with a controller-dispatched continuation steer pending (continueWith sets awaitingExecution). */
  const awaiting = new Set<string>()
  const controller = {
    noteSessionDirectory: () => {},
    ownerActive: (id: string) => awaiting.has(id),
    onExecutionStarted: (id: string) => void calls.started.push(id),
    onExecutionSucceeded: (id: string) => void calls.succeeded.push(id),
    onExecutionFailed: () => {},
    onExecutionInterrupted: () => {},
    onBackgroundDrained: () => void calls.drained++,
    onSessionDeleted: () => {},
    onSessionMoved: () => {},
    onCompactionLanded: () => {},
  }
  const background = {
    executionStarted: () => {},
    executionEnded: () => {},
    sessionCreated: () => {},
    sessionDeleted: () => {},
    internalAgentOf: (id: string) => internal.get(id),
  }
  const compactor = {
    maybeCompact: () => {},
    onSessionDeleted: () => {},
    noteCompactionStarted: () => {},
    noteCompactionEnded: () => {},
  }
  const log = { info: () => {}, warn: () => {}, error: () => {} }
  const route = createRouter({ controller: controller as any, background: background as any, log: log as any, compactor: compactor as any })
  const event = (type: string, sessionID: string, extra: Record<string, unknown> = {}) => ({
    id: `${type}-${sessionID}-${calls.started.length}-${calls.succeeded.length}-${Math.random()}`,
    type,
    data: { sessionID, ...extra },
  })
  return { route, calls, internal, awaiting, event }
}

describe("the event router drops only harness-child wake turns", () => {
  test("an evaluator child's completion wake is not judged again", () => {
    const { route, calls, internal, event } = harness()
    route(event("session.created", "ses_judge", { parentID: "ses_owner" }))
    internal.set("ses_judge", "evaluator")
    route(event("session.execution.succeeded", "ses_judge"))
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_judge"])
  })

  test("a wake turn that starts before the child's terminal event is not judged again", () => {
    const { route, calls, internal, event } = harness()
    route(event("session.created", "ses_judge", { parentID: "ses_owner" }))
    internal.set("ses_judge", "evaluator")
    // The host folds the completion into the owner's inbox first: the wake turn is already running when
    // the child's terminal event reaches the router. The old guard stamped wakePending only on that
    // event, so the owner's started saw nothing and its succeeded spawned a second judge.
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_judge"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_judge"])
  })

  test("a continuation wake that starts before the child's terminal event is still judged", () => {
    const { route, calls, internal, awaiting, event } = harness()
    route(event("session.created", "ses_judge", { parentID: "ses_owner" }))
    internal.set("ses_judge", "evaluator")
    awaiting.add("ses_owner")
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_judge"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_judge", "ses_owner"])
  })

  test("a continuation carrying the evaluator wake is judged, not swallowed", () => {
    const { route, calls, internal, awaiting, event } = harness()
    route(event("session.created", "ses_judge", { parentID: "ses_owner" }))
    internal.set("ses_judge", "evaluator")
    route(event("session.execution.succeeded", "ses_judge"))
    // continueWith marks the goal-continuation steer before the host starts its execution; the child report and
    // the steer therefore arrive in the same wake turn. That turn is real work and must reach evaluation.
    awaiting.add("ses_owner")
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_judge", "ses_owner"])
  })

  test("an arm-time planner's completion does not swallow the kickoff turn", () => {
    const { route, calls, internal, event } = harness()
    route(event("session.created", "ses_planner", { parentID: "ses_owner" }))
    internal.set("ses_planner", "planner")
    route(event("session.execution.succeeded", "ses_planner"))
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_planner", "ses_owner"])
  })

  test("a real worker's completion wake still reaches evaluation", () => {
    const { route, calls, event } = harness()
    route(event("session.created", "ses_worker", { parentID: "ses_owner" }))
    route(event("session.execution.succeeded", "ses_worker"))
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_worker", "ses_owner"])
  })

  test("an ordinary owner turn is still evaluated", () => {
    const { route, calls, event } = harness()
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_owner"])
  })

  test("a loop planner's folded completion is not judged as a next goal turn", () => {
    const { route, calls, internal, event } = harness()
    route(event("session.created", "ses_loop_planner", { parentID: "ses_owner" }))
    internal.set("ses_loop_planner", "loop-planner")
    // The planner now folds into the goal owner directly. Its report carries the arm's next condition, so the
    // owner's wake turn must be dropped instead of spawning another evaluator over the planner's summary.
    route(event("session.execution.succeeded", "ses_loop_planner"))
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_loop_planner"])
  })

  test("a parented evaluator's folded owner wake is not judged as a second turn", () => {
    const { route, calls, internal, event } = harness()
    route(event("session.created", "ses_judge", { parentID: "ses_owner" }))
    internal.set("ses_judge", "evaluator")
    // The evaluator is a real child of the owner, so it appears in the terminal's subagents view. Its
    // completion folds into the owner; the wake guard marks that turn as plumbing and drops its succeeded.
    route(event("session.execution.succeeded", "ses_judge"))
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_judge"])
  })

  test("a lost wake succeeded cannot swallow the armed next iteration's turn", () => {
    const { route, calls, internal, event } = harness()
    route(event("session.created", "ses_judge", { parentID: "ses_owner" }))
    internal.set("ses_judge", "evaluator")
    route(event("session.execution.succeeded", "ses_judge"))
    route(event("session.execution.started", "ses_owner")) // the wake turn; its succeeded is lost
    // The loop arm starts the next iteration. No wake is pending, so this is a fresh work turn: even though the
    // earlier wake's succeeded never arrived, its flag must not swallow this turn's evaluation.
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_judge", "ses_owner"])
  })

  test("an interrupted wake cannot swallow the next genuine turn", () => {
    const { route, calls, internal, event } = harness()
    route(event("session.created", "ses_judge", { parentID: "ses_owner" }))
    internal.set("ses_judge", "evaluator")
    route(event("session.execution.succeeded", "ses_judge"))
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.interrupted", "ses_owner", { reason: "user" }))
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual(["ses_judge", "ses_owner"])
  })
})

/** A judge host that fails the first `failCount` prompts with `failure` before delivering a verdict. */
function judgeHarness(failure: "transient" | "quota", failCount = 1, staleCompletion = false) {
  evaluatorChildBySession.clear()
  const child = "ses_judge"
  const notices: string[] = []
  let prompts = 0
  let subscribes = 0
  let releaseSecond: () => void = () => {}
  const secondPrompt = new Promise<void>((resolve) => { releaseSecond = resolve })
  const error = failure === "quota"
    ? Object.assign(new Error("provider quota reached"), { status: 429 })
    : Object.assign(new Error("ECONNRESET: transient host failure"), { status: 500 })
  const ctx = {
    location: { directory: "/tmp" },
    session: {
      get: async () => ({ model: { providerID: "p", id: "m" } }),
      create: async () => ({ id: child }),
      prompt: async () => {
        prompts++
        if (prompts <= failCount) throw error
        releaseSecond()
      },
      context: async () => [
        { type: "user", text: "<goal>Reply with DONE</goal>" },
        { type: "assistant", content: [{ type: "text", text: "DONE" }] },
      ],
    },
    event: {
      subscribe: (opts: { signal?: AbortSignal }) => (async function* () {
        if (++subscribes === 1 && failCount > 0) {
          // The first generation fails at the prompt. Hold the stream open until its abort instead of
          // ending early, which would resolve the wait without recording the spawn failure.
          await new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve(), { once: true }))
          return
        }
        await secondPrompt
        if (staleCompletion) yield { type: "session.execution.succeeded", data: { sessionID: child } }
        yield { type: "session.execution.started", data: { sessionID: child } }
        yield { type: "session.text.delta", data: { sessionID: child, delta: '{"verdict":"met","reason":"the worker replied DONE"}' } }
        yield { type: "session.execution.succeeded", data: { sessionID: child } }
      })(),
    },
  }
  const controller = {
    activeCondition: () => "Reply with DONE",
    isActive: async () => false,
    live: () => undefined,
  }
  const harness = createHarness({
    ctx: ctx as any,
    config: {} as any,
    log: { info: () => {}, warn: () => {}, error: () => {} } as any,
    lifetime: new AbortController(),
    probe: false,
    nestedHeadless: false,
    controller: () => controller as any,
    background: () => ({ noteInternal: () => {}, internalAgentOf: () => undefined }) as any,
    emit: () => ({ notice: (n: { message: string }) => void notices.push(n.message) }) as any,
    noteInternal: () => {},
    asEvaluatorError: (v: unknown) => (v instanceof Error ? v : new Error(String(v))),
    settle: async () => {},
    planScopeFor: () => undefined,
    EVALUATION_SUMMARY_CHARS: 4000,
    EVALUATION_SETTLE_MS: 0,
    sleep: async () => {},
  })
  return { harness, notices, prompts: () => prompts }
}

describe("a transient judge-child failure is retried", () => {
  test("the goal still gets a verdict after one failed spawn", async () => {
    const { harness, notices, prompts } = judgeHarness("transient", 1)
    const result = await harness.nativeVerdict("ses_owner", new AbortController().signal, 1, true)
    expect(result).toEqual({ verdict: "met", reason: "the worker replied DONE" })
    expect(prompts()).toBe(2)
    expect(notices.some((n) => n.includes("retrying"))).toBe(true)
  })

  test("a quota error fails closed without retrying", async () => {
    const { harness, prompts } = judgeHarness("quota", 3)
    await expect(harness.nativeVerdict("ses_owner", new AbortController().signal, 1, true)).rejects.toThrow()
    expect(prompts()).toBe(1)
  })
})

describe("a reused evaluator child's completion is not dispatched twice", () => {
  test("a stale succeeded before this generation's started is ignored", async () => {
    const { harness } = judgeHarness("transient", 0, true)
    const result = await harness.nativeVerdict("ses_owner", new AbortController().signal, 1, true)
    expect(result).toEqual({ verdict: "met", reason: "the worker replied DONE" })
  })
})

describe("a planner interrupt without a started event does not stall the kickoff", () => {
  test("the interrupt ends the wait instead of riding to the hard ceiling", async () => {
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test
    evaluatorChildBySession.clear()
    const child = "ses_planner"
    const lifetime = new AbortController()
    const ctx = {
      location: { directory: "/tmp" },
      session: {
        get: async () => ({ model: { providerID: "p", id: "m" } }),
        create: async () => ({ id: child }),
        prompt: async () => {},
        context: async () => [],
      },
      event: {
        subscribe: () => (async function* () {
          // The soft budget expired and the host cancelled the reused child before any started/delta
          // arrived in this generation. The interrupt is a real outcome, not a stale replay.
          yield { type: "session.execution.interrupted", data: { sessionID: child, reason: "budget" } }
        })(),
      },
    }
    const controller = { showPlanning: () => {}, endPlanning: () => {} }
    const harness = createHarness({
      ctx: ctx as any,
      config: {} as any,
      log: { info: () => {}, warn: () => {}, error: () => {} } as any,
      lifetime,
      probe: false,
      nestedHeadless: false,
      controller: () => controller as any,
      background: () => ({ noteInternal: () => {}, internalAgentOf: () => undefined }) as any,
      emit: () => ({ notice: () => {} }) as any,
      noteInternal: () => {},
      asEvaluatorError: (v: unknown) => (v instanceof Error ? v : new Error(String(v))),
      settle: async () => {},
      planScopeFor: () => undefined,
      EVALUATION_SUMMARY_CHARS: 4000,
      EVALUATION_SETTLE_MS: 0,
      sleep: async () => { await Bun.sleep(5) },
    })
    try {
      const outcome = await Promise.race([
        harness.planGoal("ses_owner", "fix the parser").then(() => "settled" as const),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 400)),
      ])
      expect(outcome).toBe("settled")
    } finally {
      lifetime.abort()
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    }
  })
})

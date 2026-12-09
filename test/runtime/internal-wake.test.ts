/**
 * A turn is judged only when its provider stream goes idle. `session.execution.succeeded` is bookkeeping,
 * not a judge trigger: it can arrive while the final report is still streaming. These tests pin the
 * stream-idle trigger and the activity resets that keep a working turn from being judged early.
 */
import { describe, expect, test } from "bun:test"
import { createRouter, STREAM_IDLE_MS } from "../../src/runtime/events.ts"
import { createHarness, evaluatorChildBySession } from "../../src/harness.ts"
import { EvaluationCancelledError } from "../../src/runtime/evaluator.ts"

const idle = () => new Promise((r) => setTimeout(r, STREAM_IDLE_MS + 40))

function router(probe?: { parentBusy?: (sessionID: string) => Promise<boolean> }) {
  const calls = {
    succeeded: [] as string[],
    started: [] as string[],
    tools: [] as string[],
    failed: [] as string[],
    interrupted: [] as string[],
    drained: 0,
  }
  const controller = {
    noteSessionDirectory: () => {},
    ownerActive: () => false,
    onExecutionStarted: (id: string) => void calls.started.push(id),
    onToolCalled: (id: string) => void calls.tools.push(id),
    onExecutionSucceeded: (id: string) => void calls.succeeded.push(id),
    onExecutionFailed: (id: string) => void calls.failed.push(id),
    onExecutionInterrupted: (id: string) => void calls.interrupted.push(id),
    onBackgroundDrained: () => void calls.drained++,
    onSessionDeleted: () => {},
    onSessionMoved: () => {},
  }
  const inFlight = new Set<string>()
  const background = {
    executionStarted: (id: string) => void inFlight.add(id),
    executionEnded: (id: string) => void inFlight.delete(id),
    executionInFlight: (id: string) => inFlight.has(id),
    sessionCreated: () => {},
    sessionDeleted: () => {},
    internalAgentOf: () => undefined,
  }
  const compactor = { noteCompactionEnded: () => {} }
  const log = { info: () => {}, warn: () => {}, error: () => {} }
  const route = createRouter({ controller: controller as any, background: background as any, log: log as any, compactor: compactor as any, ...(probe ? { parentBusy: probe.parentBusy } : {}) })
  let n = 0
  const event = (type: string, sessionID: string, extra: Record<string, unknown> = {}) => ({ id: `e-${n++}`, type, data: { sessionID, ...extra } })
  return { route, calls, event }
}

describe("the router judges on stream idle, never on a terminal event", () => {
  test("a succeeded event with no streamed text does not judge", async () => {
    const { route, calls, event } = router()
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    await new Promise((r) => setTimeout(r, 120))
    expect(calls.succeeded).toEqual([])
  })

  test("the turn is judged once its own text stream goes idle", async () => {
    const { route, calls, event } = router()
    route(event("session.execution.started", "ses_owner"))
    route(event("session.text.delta", "ses_owner", { delta: "the report" }))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual([])
    await idle()
    expect(calls.succeeded).toEqual(["ses_owner"])
  })

  test("a later delta pushes the turn end out instead of judging the first segment", async () => {
    const { route, calls, event } = router()
    route(event("session.text.delta", "ses_owner", { delta: "segment one" }))
    await new Promise((r) => setTimeout(r, 300))
    route(event("session.text.delta", "ses_owner", { delta: "segment two" }))
    expect(calls.succeeded).toEqual([])
    await idle()
    expect(calls.succeeded).toEqual(["ses_owner"])
  })

  test("a tool call is activity: it delays the judge until the tool and the stream both stop", async () => {
    const { route, calls, event } = router()
    route(event("session.text.delta", "ses_owner", { delta: "running a check" }))
    await new Promise((r) => setTimeout(r, 300))
    route(event("session.tool.called", "ses_owner"))
    expect(calls.tools).toEqual(["ses_owner"])
    expect(calls.succeeded).toEqual([])
    await idle()
    expect(calls.succeeded).toEqual(["ses_owner"])
  })

  test("execution.started alone does not arm the idle judge", async () => {
    const { route, calls, event } = router()
    route(event("session.execution.started", "ses_owner"))
    await idle()
    expect(calls.succeeded).toEqual([])
  })

  test("a no-output turn is judged once after execution.succeeded re-arms the idle window", async () => {
    const { route, calls, event } = router()
    route(event("session.execution.started", "ses_owner"))
    route(event("session.execution.succeeded", "ses_owner"))
    expect(calls.succeeded).toEqual([])
    await idle()
    expect(calls.succeeded).toEqual(["ses_owner"])
  })

  test("execution.succeeded clears a timer armed by earlier activity and re-arms from completion", async () => {
    const { route, calls, event } = router()
    route(event("session.execution.started", "ses_owner"))
    route(event("session.text.delta", "ses_owner", { delta: "half" }))
    // A delta arms the idle timer; succeeded must clear it and measure quiet from completion.
    await new Promise((r) => setTimeout(r, 300))
    route(event("session.execution.succeeded", "ses_owner"))
    await new Promise((r) => setTimeout(r, 200))
    expect(calls.succeeded).toEqual([])
    await idle()
    expect(calls.succeeded).toEqual(["ses_owner"])
  })

  test("a new execution started inside the idle window cancels the previous turn's judge", async () => {
    const { route, calls, event } = router()
    route(event("session.text.delta", "ses_owner", { delta: "segment one" }))
    await new Promise((r) => setTimeout(r, 100))
    // The next turn begins before the previous window elapses: judging now would evaluate the
    // new execution mid-turn (and could steer a continuation into it).
    route(event("session.execution.started", "ses_owner"))
    await idle()
    expect(calls.succeeded).toEqual([])
    expect(calls.started).toEqual(["ses_owner"])
  })

  test("a failed or interrupted execution drops the pending judge", async () => {
    const { route, calls, event } = router()
    route(event("session.text.delta", "ses_owner", { delta: "partial" }))
    route(event("session.execution.interrupted", "ses_owner", { reason: "user" }))
    await idle()
    expect(calls.succeeded).toEqual([])
    expect(calls.interrupted).toEqual(["ses_owner"])
  })

  test("a quiet stream is not a turn end while the execution is still in flight", async () => {
    const { route, calls, event } = router()
    route(event("session.execution.started", "ses_owner"))
    route(event("session.text.delta", "ses_owner", { delta: "working on it" }))
    // No delta for a whole window while a tool runs or the model reasons: judging here would
    // score partial work as the turn's report and stamp a straggler that swallows the real end.
    await idle()
    expect(calls.succeeded).toEqual([])
    route(event("session.execution.succeeded", "ses_owner"))
    await idle()
    expect(calls.succeeded).toEqual(["ses_owner"])
  })

  test("the host busy probe keeps a reloaded instance from judging a live turn", async () => {
    let busy = true
    const { route, calls, event } = router({ parentBusy: async () => busy })
    // After a reload the in-memory tracker no longer knows the running execution; the host stamp does.
    route(event("session.text.delta", "ses_owner", { delta: "after a reload" }))
    await idle()
    expect(calls.succeeded).toEqual([])
    busy = false
    route(event("session.text.delta", "ses_owner", { delta: "the report" }))
    await idle()
    expect(calls.succeeded).toEqual(["ses_owner"])
  })
})

/** A judge host that fails the first `failCount` prompts with `failure` before delivering a verdict. */
function judgeHarness(failure: "transient" | "quota" | "interrupt", failCount = 1, staleCompletion = false) {
  evaluatorChildBySession.clear()
  const child = "ses_judge"
  const notices: string[] = []
  let prompts = 0
  let subscribes = 0
  let releaseSecond: () => void = () => {}
  const secondPrompt = new Promise<void>((resolve) => { releaseSecond = resolve })
  const error = failure === "quota"
    ? Object.assign(new Error("provider quota reached"), { status: 429 })
    : failure === "interrupt"
      ? undefined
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
        if (failure === "interrupt") {
          // The user pressed esc in the subagents view after this generation started. The bus stays open
          // with no further event, so only the interrupt itself can end the wait.
          yield { type: "session.execution.started", data: { sessionID: child } }
          yield { type: "session.execution.interrupted", data: { sessionID: child, reason: "user" } }
          await new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve(), { once: true }))
          return
        }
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

describe("a cancelled judge child settles the verdict wait", () => {
  test("an interrupt after the generation started fails as a cancellation instead of re-subscribing forever", async () => {
    const { harness } = judgeHarness("interrupt", 0)
    const outcome = await Promise.race([
      harness.nativeVerdict("ses_owner", new AbortController().signal, 1, true).then(() => "verdict" as const, (error: unknown) => error),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 500)),
    ])
    // Before the interrupt was observed, the wait re-subscribed on an open bus with no terminal event:
    // the goal stayed "checking" until a restart. A cancellation must reject promptly and keep its identity.
    expect(outcome).not.toBe("timeout")
    expect(outcome).toBeInstanceOf(EvaluationCancelledError)
    expect((outcome as Error).message).toContain("cancelled (user)")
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
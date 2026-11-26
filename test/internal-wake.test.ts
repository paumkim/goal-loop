/**
 * The evaluator child completes with a host `<subagent>` report that wakes its owner. That wake is plumbing:
 * judging it spawned a second evaluator and a continuation steer after the verdict had already landed. Only that
 * one wake turn is dropped. The arm-time planner also completes into the worker, but before the raw kickoff, so
 * its completion must NOT swallow the first work turn. Worker reports still wake and are judged.
 */
import { describe, expect, test } from "bun:test"
import { createRouter } from "../src/runtime/events.ts"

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
    ancestorsOf: async () => [],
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

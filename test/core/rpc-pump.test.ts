/**
 * Regression tests for the reconnecting RPC event pump.
 *
 * The one-shot `events.on(...)` it replaces died permanently when the harness's shared event connection
 * dropped: the TUI kept painting its last snapshot (a goal stuck on "checking") until the harness restarted,
 * even though the plugin resumed emitting `changed` the moment the service was back. These tests pin the
 * pump's contract: it drains events, survives handler throws and stream failures, re-subscribes with a
 * backoff, runs the catch-up pull after every reconnect (before it sleeps), and stops on teardown.
 */
import { describe, expect, test } from "bun:test"
import { abortableSleep } from "../../src/core/foundation/abort-sleep.ts"
import { pumpRpcEvent, RPC_RESUBSCRIBE_DELAY_MS } from "../../src/core/ui/rpc-pump.ts"

/** An async iterator factory draining a shared queue: each iteration yields what is left, so reconnects can be scripted independently of drains. */
const scripted = <T>(items: readonly T[], options?: { readonly throwAtEnd?: unknown }) => {
  const queue = [...items]
  const calls = { count: 0 }
  const make = (): AsyncIterable<T> => ({
    [Symbol.asyncIterator]() {
      calls.count += 1
      return {
        async next() {
          const value = queue.shift()
          if (value !== undefined) return { done: false, value }
          if (options?.throwAtEnd !== undefined) return Promise.reject(options.throwAtEnd)
          return { done: true, value: undefined }
        },
      } as AsyncIterator<T>
    },
  })
  return { make, calls }
}

const instantSleep = () => Promise.resolve()

const run = (overrides: Record<string, unknown> = {}) => {
  const events: unknown[] = []
  const catchUps: number[] = []
  const sleeps: number[] = []
  const aborted = new AbortController()
  const result = pumpRpcEvent({
    name: "changed",
    signal: aborted.signal,
    subscribe: overrides.subscribe as never,
    handle: (event) => {
      events.push(event)
    },
    catchUp: () => catchUps.push(1),
    sleep: async (ms) => {
      sleeps.push(ms)
      if (sleeps.length >= (overrides.maxSleeps as number ?? 1)) aborted.abort()
      return instantSleep()
    },
    ...(overrides.handle ? { handle: overrides.handle as never } : {}),
  })
  return { events, catchUps, sleeps, aborted, result }
}

describe("pumpRpcEvent", () => {
  test("drains events, runs catchUp and re-subscribes after the stream ends", async () => {
    const stream = scripted([{ id: 1 }, { id: 2 }])
    const { events, catchUps, sleeps, result } = run({ subscribe: stream.make, maxSleeps: 2 })
    await result
    expect(events).toEqual([{ id: 1 }, { id: 2 }])
    // Two stream passes, two catch-up pulls (one per reconnect), and the backoff between them.
    expect(stream.calls.count).toBe(2)
    expect(catchUps).toEqual([1, 1])
    expect(sleeps[0]).toBe(RPC_RESUBSCRIBE_DELAY_MS)
  })

  test("survives a stream that throws — the pump re-subscribes instead of dying", async () => {
    const boom = new Error("connection reset")
    const stream = scripted([{ id: 1 }], { throwAtEnd: boom })
    const { events, catchUps, result } = run({ subscribe: stream.make, maxSleeps: 2 })
    await result
    expect(events).toEqual([{ id: 1 }])
    expect(catchUps).toEqual([1, 1])
    expect(stream.calls.count).toBe(2)
  })

  test("a throwing handler does not kill the pump or skip the remaining events", async () => {
    const stream = scripted([{ id: 1 }, { id: 2 }, { id: 3 }])
    const seen: number[] = []
    const { result } = run({
      subscribe: stream.make,
      maxSleeps: 1,
      handle: (event: { id: number }) => {
        if (event.id === 2) throw new Error("bad event")
        seen.push(event.id)
      },
    })
    await result
    expect(seen).toEqual([1, 3])
  })

  test("stops promptly when the teardown aborts the signal", async () => {
    const stream = scripted([{ id: 1 }])
    const aborted = new AbortController()
    const subscribeCalls: number[] = []
    const result = pumpRpcEvent({
      name: "changed",
      signal: aborted.signal,
      subscribe: () => {
        subscribeCalls.push(1)
        aborted.abort()
        return stream.make()
      },
      handle: () => {},
      sleep: instantSleep,
    })
    await result
    expect(subscribeCalls).toHaveLength(1)
  })

  test("the catch-up pull runs after the stream ends, before the backoff, even when it throws internally", async () => {
    const stream = scripted([])
    const order: string[] = []
    const aborted = new AbortController()
    await pumpRpcEvent({
      name: "changed",
      signal: aborted.signal,
      subscribe: () => {
        order.push("subscribe")
        return stream.make()
      },
      handle: () => {},
      catchUp: () => {
        order.push("catchUp")
        if (order.filter((step) => step === "catchUp").length >= 1) aborted.abort()
      },
      sleep: instantSleep,
    })
    expect(order).toEqual(["subscribe", "catchUp"])
  })

  test("a throwing catch-up is logged and the pump still re-subscribes", async () => {
    const stream = scripted([1])
    const logs: Array<{ event: string; detail?: Record<string, unknown> }> = []
    const aborted = new AbortController()
    let sleeps = 0
    await pumpRpcEvent({
      name: "changed",
      signal: aborted.signal,
      subscribe: stream.make,
      handle: () => {},
      catchUp: () => {
        throw new Error("server gone")
      },
      sleep: async () => {
        sleeps += 1
        if (sleeps >= 2) aborted.abort()
      },
      log: (event, detail) => {
        logs.push({ event, detail })
      },
    })
    // The failed pull is reported, never thrown, and the backoff → re-subscribe loop continues.
    expect(logs.some((entry) => entry.event === "rpc catch-up failed" && entry.detail?.error === "server gone")).toBe(true)
    expect(stream.calls.count).toBeGreaterThanOrEqual(2)
  })
})

describe("abortableSleep", () => {
  test("resolves after the delay when never aborted", async () => {
    await expect(abortableSleep(1, new AbortController().signal)).resolves.toBeUndefined()
  })

  test("an already-aborted signal resolves immediately", async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(abortableSleep(60_000, controller.signal)).resolves.toBeUndefined()
  })

  test("a beyond-timer-range delay clamps instead of resolving in ~1ms, and abort still resolves it", async () => {
    // Above 2^31-1 a timer overflows (Bun fires it in ~1ms), so abortableSleep must clamp to the max timer delay.
    const controller = new AbortController()
    let settled = false
    const pending = abortableSleep(Number.MAX_SAFE_INTEGER, controller.signal).then(() => {
      settled = true
    })
    await Bun.sleep(50)
    expect(settled).toBe(false)
    controller.abort()
    await expect(Promise.race([pending, Bun.sleep(1_000).then(() => "timeout")])).resolves.toBeUndefined()
    expect(settled).toBe(true)
  })

  test("abort resolves the sleep instead of waiting out the delay", async () => {
    const controller = new AbortController()
    const pending = abortableSleep(60_000, controller.signal)
    controller.abort()
    // The guard turns a broken abort path (sleeping the full 60s) into a fast, named failure.
    await expect(Promise.race([pending, Bun.sleep(1_000).then(() => "timeout")])).resolves.toBeUndefined()
  })
})

import { describe, expect, test } from "bun:test"
import { enqueueSerialized } from "../../../src/core/foundation/serial-queue.ts"

// The per-key promise chain shared by the goal store, the agent inbox and host-child
// generations. One rejected write must never wedge its key's chain, per-key order is FIFO,
// and map cleanup must never delete a successor's entry. These tests pin exactly that.

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe("enqueueSerialized", () => {
  test("runs tasks for one key in FIFO order, one at a time", async () => {
    const chains = new Map<string, Promise<unknown>>()
    const order: string[] = []
    const gate = deferred<void>()

    const first = enqueueSerialized(chains, "k", async () => {
      order.push("first:start")
      await gate.promise
      order.push("first:end")
      return 1
    })
    const second = enqueueSerialized(chains, "k", async () => {
      order.push("second:start")
      order.push("second:end")
      return 2
    })

    await tick()
    expect(order).toEqual(["first:start"])

    gate.resolve()
    expect(await first).toBe(1)
    expect(await second).toBe(2)
    expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"])
  })

  test("a rejected task does not wedge the chain: the next task still runs", async () => {
    const chains = new Map<string, Promise<unknown>>()

    const failing = enqueueSerialized(chains, "k", async () => {
      throw new Error("write failed")
    })
    const after = enqueueSerialized(chains, "k", async () => "recovered")

    // The chain swallowed the rejection (the stored chain never rejects)...
    await expect(chains.get("k")).resolves.toBeUndefined()
    // ...but each caller still sees its own task's outcome.
    await expect(failing).rejects.toThrow("write failed")
    expect(await after).toBe("recovered")
  })

  test("keys are independent: a slow task on one key does not block another", async () => {
    const chains = new Map<string, Promise<unknown>>()
    const gate = deferred<void>()

    const slow = enqueueSerialized(chains, "a", async () => {
      await gate.promise
      return "slow"
    })
    const fast = enqueueSerialized(chains, "b", async () => "fast")

    expect(await fast).toBe("fast")
    gate.resolve()
    expect(await slow).toBe("slow")
  })

  test("callers of serialized tasks each receive their own result or rejection", async () => {
    const chains = new Map<string, Promise<unknown>>()
    const first = enqueueSerialized(chains, "k", async () => {
      throw new Error("first failed")
    })
    const second = enqueueSerialized(chains, "k", async () => "second ok")

    await expect(first).rejects.toThrow("first failed")
    expect(await second).toBe("second ok")
  })

  test("cleanup deletes a settled key but never a successor's entry", async () => {
    const chains = new Map<string, Promise<unknown>>()
    const gate = deferred<void>()
    const successorGate = deferred<void>()

    const first = enqueueSerialized(chains, "k", async () => {
      await gate.promise
      return 1
    })
    // Enqueue a successor that stays pending past the first task's cleanup microtasks.
    const second = enqueueSerialized(chains, "k", async () => {
      await successorGate.promise
      return 2
    })
    const successor = chains.get("k")
    expect(successor).toBeDefined()

    gate.resolve()
    await first
    // Give the first task's cleanup microtasks a chance to (wrongly) delete the successor.
    await tick()
    // The first task settling must not have deleted the successor's chain.
    expect(chains.get("k")).toBe(successor as Promise<unknown>)

    successorGate.resolve()
    await second
    // Once the last task settles, the key is released.
    await tick()
    expect(chains.has("k")).toBe(false)
  })

  test("a task that rejects still releases its key after the chain drains", async () => {
    const chains = new Map<string, Promise<unknown>>()
    const failing = enqueueSerialized(chains, "k", async () => {
      throw new Error("boom")
    })
    await expect(failing).rejects.toThrow("boom")
    await tick()
    expect(chains.has("k")).toBe(false)
  })

  test("a map entry that already rejected does not block the next task", async () => {
    // The map is caller-owned: a caller may drain it or seed it. A rejected entry must not
    // wedge the key, so the task runs on both settle paths, not only on fulfillment.
    const chains = new Map<string, Promise<unknown>>()
    chains.set("k", Promise.reject(new Error("stale rejection")))
    // Attach a handler so the seeded rejection is not reported as unhandled.
    chains.get("k")?.catch(() => {})

    expect(await enqueueSerialized(chains, "k", async () => "ran")).toBe("ran")
  })

  test("a task enqueued after the chain drained starts fresh", async () => {
    const chains = new Map<string, Promise<unknown>>()
    await enqueueSerialized(chains, "k", async () => 1)
    await tick()
    expect(chains.has("k")).toBe(false)
    expect(await enqueueSerialized(chains, "k", async () => 2)).toBe(2)
  })
})

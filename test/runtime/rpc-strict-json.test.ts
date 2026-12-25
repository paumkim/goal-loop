/**
 * RPC payload strict-JSON hygiene (host JSONValue gate).
 *
 * The controller-side snapshots this file used to walk are gone with the server goal runtime; the
 * surviving RPC surface is the work-loop pair (`work`, `stop`). The host still rejects an
 * explicit-undefined key anywhere in a payload with `SchemaError(Expected JSON value at …)`, so
 * each handler's output is held to the same recursive key walk, together with its benign and
 * fail-loud paths.
 */
import { describe, expect, test } from "bun:test"
import { GoalRpc } from "../../src/runtime/rpc.ts"
import { createRpcHandlers } from "../../src/runtime/rpc-handlers.ts"
import type { WorkLoopSnapshot } from "../../src/core/foundation/types.ts"

const assertJsonSafe = (value: unknown, path: string): void => {
  if (value === undefined) throw new Error(`explicit undefined at ${path}`)
  if (Array.isArray(value)) {
    value.forEach((entry, i) => assertJsonSafe(entry, `${path}[${i}]`))
    return
  }
  if (typeof value === "object" && value !== null && (value as Record<string, unknown>).constructor === Object) {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      assertJsonSafe(entry, `${path}.${key}`)
    }
  }
}

const log = (warnings: unknown[] = []) => ({
  info() {},
  warn: (_message: string, extra?: unknown) => void warnings.push(extra),
  error() {},
})

describe("work RPC strict-JSON hygiene (host JSONValue gate)", () => {
  test("the client contract carries the work-loop methods", () => {
    expect(Object.keys(GoalRpc.methods)).toEqual(["work", "stop", "newTab"])
  })

  test("a snapshot with omitted optional fields stays strict JSON", async () => {
    const snapshot: WorkLoopSnapshot = { armed: true, reportSeen: false }
    const handlers = createRpcHandlers({ log: log(), workStatus: () => snapshot })
    const out = await handlers.work({ sessionID: "ses_1" })
    expect(out).toEqual({ work: { armed: true, reportSeen: false } })
    expect(() => assertJsonSafe(out, "work")).not.toThrow()
  })

  test("a fully populated snapshot stays strict JSON", async () => {
    const snapshot: WorkLoopSnapshot = { armed: true, idleSinceMs: 10, armedAtMs: 5, reportSeen: true, blocker: "no commits" }
    const handlers = createRpcHandlers({ log: log(), workStatus: async () => snapshot })
    const out = await handlers.work({ sessionID: "ses_1" })
    expect(() => assertJsonSafe(out, "work")).not.toThrow()
  })

  test("lightweight constructions and malformed input answer the benign null", async () => {
    const warnings: unknown[] = []
    const handlers = createRpcHandlers({ log: log(warnings) })
    expect(await handlers.work({ sessionID: "ses_1" })).toEqual({ work: null })
    expect(await handlers.work({})).toEqual({ work: null })
    expect(await handlers.work(undefined)).toEqual({ work: null })
    expect(warnings).toHaveLength(2)
  })

  test("the stop result stays strict JSON", async () => {
    const handlers = createRpcHandlers({ log: log(), workStop: async () => ({ stopped: true }) })
    const out = await handlers.stop({ sessionID: "ses_1" })
    expect(out).toEqual({ stopped: true })
    expect(() => assertJsonSafe(out, "stop")).not.toThrow()
  })

  test("a failed status read rejects after warning so the poller keeps its last paint", async () => {
    const warnings: unknown[] = []
    const handlers = createRpcHandlers({
      log: log(warnings),
      workStatus: async () => {
        throw new Error("storage down")
      },
    })
    await expect(handlers.work({ sessionID: "ses_1" })).rejects.toThrow("storage down")
    expect(warnings).toHaveLength(1)
  })
})

/**
 * Retirement guard for the durable queue: a `/loop` prompt no longer creates the
 * `.goal-loop/loop/queue.jsonl` history, and the loop CLI is not shipped.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import plugin from "../../index.ts"
import { context, repository } from "./helpers"

const ROOT = join(import.meta.dir, "..", "..")

describe("the queue history is retired", () => {
  test("a /loop prompt writes no queue file", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      await hooks.prompt!({ sessionID: "ses_1", messageID: "msg_1", prompt: { text: "/loop ship it" }, metadata: {}, delivery: "steer" })
      expect(existsSync(join(directory, ".goal-loop/loop"))).toBe(false)
    } finally {
      await dispose?.()
    }
  })

  test("the queue CLI is not shipped", () => {
    expect(readFileSync(join(ROOT, "package.json"), "utf8")).not.toContain("packages/loop/bin")
  })
})

/**
 * Retirement guard: the judge-reply truthfulness path of `goal_msg_send` is retired.
 *
 * This file used to prove that a judge which could not answer never left the asking session believing it
 * had been notified of a reply: the failure was written to the sender's inbox and a "Judge reply failed"
 * notice was addressed to the sender. That whole path was driven by `evaluatorChildBySession` from
 * `src/harness.ts`, which no longer exists, and the goal runtime that owned the judge child is gone.
 * The surviving messaging tools are covered by `test/plugin/messaging.test.ts`; what is left to pin here
 * is that the retired harness module cannot come back unnoticed.
 */
import { describe, expect, test } from "bun:test"

describe("goal_msg_send judge reply path (retired)", () => {
  test("the deleted harness module is gone, so there is no judge child registry to consult", async () => {
    // Computed so TypeScript does not try to resolve a deliberately missing module at compile time.
    const specifier = ["..", "..", "src", "harness.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow()
  })
})

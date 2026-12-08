/** The /goal and /loop command edges: a failed start must not strand a goal, and bad input is stated. */
import { describe, expect, test } from "bun:test"
import { SID, flush, harness } from "./controller-harness.ts"

describe("goal start failure", () => {
  test("a rejected start prompt marks the goal failed and rethrows", async () => {
    const h = harness()
    h.queuePrompt(new Error("host down"))
    await expect(h.set()).rejects.toThrow("host down")
    expect(h.controller.get(SID)?.status).toBe("failed")
    expect(h.controller.get(SID)?.reason).toContain("Could not start the goal: host down")
  })

  test("a rejection from a superseded arm leaves the newer goal untouched", async () => {
    const h = harness()
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_, rejectPromise) => { reject = rejectPromise })
    h.queuePrompt(pending)
    // Attach the outcome handler before releasing: the rejection must never be unhandled.
    const first = h.set("first").catch((error: Error) => error)
    await flush()
    // The second command replaces the first goal before the first arm's prompt rejects.
    await h.set("second")
    reject(new Error("host down"))
    expect(await first).toBeInstanceOf(Error)
    expect(h.controller.get(SID)?.condition).toBe("second")
    expect(h.controller.get(SID)?.status).toBe("active")
  })
})

describe("command input notices", () => {
  test("an invalid loop count is quoted, sanitized and capped", () => {
    const h = harness()
    h.controller.noteInvalidLoopCount(SID, "abc")
    expect(h.notices.at(-1)?.title).toBe("Loop count ignored")
    expect(h.notices.at(-1)?.message).toBe('"abc" is not a valid loop count (an integer from 1 to 1000); using the default limit of 5.')
  })

  test("an empty loop count suffix says nothing was provided", () => {
    const h = harness()
    h.controller.noteInvalidLoopCount(SID, "")
    expect(h.notices.at(-1)?.message).toContain("nothing was provided after `/loop-` or `/loop=`")
  })

  test("non-printable and astral characters become one '?', and a long suffix is capped", () => {
    const h = harness()
    h.controller.noteInvalidLoopCount(SID, "a\n😀b")
    expect(h.notices.at(-1)?.message).toContain('"a??b" is not a valid loop count')
    h.controller.noteInvalidLoopCount(SID, "x".repeat(40))
    expect(h.notices.at(-1)?.message).toContain(`"${"x".repeat(32)}..." is not a valid loop count`)
  })

  test("an over-long condition is refused with its exact length and the limit", () => {
    const h = harness()
    h.controller.noteConditionTooLong(SID, 2100, 2000)
    expect(h.notices.at(-1)?.title).toBe("Loop not set")
    expect(h.notices.at(-1)?.level).toBe("error")
    expect(h.notices.at(-1)?.message).toBe("Goal condition is 2100 characters; the limit is 2000.")
  })
})

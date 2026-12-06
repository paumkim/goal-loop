import { describe, expect, test } from "bun:test"
import { conditionRequiresToolWork } from "../../src/runtime/controller/verdict.ts"
import { SID, harness, met } from "./controller-harness.ts"

/**
 * The turn-1 zero-tool downgrade must not fire on a condition a text reply alone satisfies: the judge's
 * `met` is terminal there, with no continuation turn and no second judge generation. Live evidence:
 * ses_db3cd9… — judge said met on turn 1, the gate downgraded over the word "test" in "test message",
 * and the goal burned a second turn plus a second evaluation to land the same met.
 */
describe("zero-tool met gate: response-shaped conditions land met on turn 1", () => {
  test("the cited session condition achieves on the first zero-tool met, with no continuation and no re-evaluation", async () => {
    const h = harness()
    await h.set("Respond with a short confirmation that this is a test message and the system is responding.")
    h.verdicts.push(met("The parent summary directly confirms the test message was received"))
    await h.turn(0)
    expect(h.controller.get(SID)?.status).toBe("achieved")
    expect(h.controller.get(SID)?.history).toHaveLength(1)
    expect(h.controller.get(SID)?.history[0]?.verdict).toBe("met")
    expect(h.requests).toHaveLength(1) // exactly one judge generation
    expect(h.calls.synthetic).toHaveLength(0) // no continuation steer
  })

  test("a write-a-reply condition also achieves on the first zero-tool met", async () => {
    const h = harness()
    await h.set("Write a reply confirming that this is a test message and the system is responding.")
    h.verdicts.push(met("reply sent"))
    await h.turn(0)
    expect(h.controller.get(SID)?.status).toBe("achieved")
    expect(h.requests).toHaveLength(1)
    expect(h.calls.synthetic).toHaveLength(0)
  })

  test("a genuine production condition still downgrades a zero-tool turn-1 met, then lands on the worked turn", async () => {
    const h = harness()
    await h.set("all tests pass")
    h.verdicts.push(met("done"))
    await h.turn(0)
    const record = h.controller.get(SID)
    expect(record?.status).toBe("active")
    expect(record?.history[0]?.verdict).toBe("not_met")
    expect(record?.history[0]?.reason).toContain("only state inspection")
    expect(h.calls.synthetic).toHaveLength(1) // continuation dispatched
    h.verdicts.push(met("done after running"))
    await h.turn(0)
    expect(h.controller.get(SID)?.status).toBe("achieved")
    expect(h.requests).toHaveLength(2)
  })

  test("a hard artifact in the condition overrides the response shape", async () => {
    const h = harness()
    await h.set("Respond with a confirmation once the file is committed and all tests pass")
    h.verdicts.push(met("confirmed"))
    await h.turn(0)
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.get(SID)?.history[0]?.verdict).toBe("not_met")
    expect(h.calls.synthetic).toHaveLength(1)
  })
})

describe("conditionRequiresToolWork", () => {
  test("response-shaped and bare-test-mention conditions do not require tool work", () => {
    for (const condition of [
      "Respond with a short confirmation that this is a test message and the system is responding.",
      "Write a reply confirming the system is responding.",
      "Write a test message confirming the system is responding.",
      "Confirm the system is responding.",
      "Reply with a test message.",
    ]) {
      expect(conditionRequiresToolWork(condition)).toBe(false)
    }
  })

  test("test-suite and artifact production conditions require tool work", () => {
    for (const condition of [
      "all tests pass",
      "tests are green",
      "Run the test suite and fix failures",
      "Write a regression test for the parser",
      "Add a test for the parser",
      "Create a file `x` and commit it",
      "Fix the failing tests and commit",
      "Report that all tests pass",
      "Respond with a confirmation once the file is committed and all tests pass",
    ]) {
      expect(conditionRequiresToolWork(condition)).toBe(true)
    }
  })
})

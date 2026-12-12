/**
 * A delegated child's completion wakes its idle parent; it is not the parent's finished work. The harness
 * strips <background-result> messages before it builds judge evidence and the summaryReported gate signal.
 */
import { describe, expect, test } from "bun:test"
import { evaluationAbstention } from "../../src/core/judging/evaluation-gate.ts"
import { currentTurnStart, hasParentReport, renderParentSummary, withoutSubagentReports } from "../../src/core/judging/transcript.ts"

const steer = { type: "user", text: "<goal-checkin>still working?</goal-checkin>", metadata: { source: "goal" } }
const childReport = (body: string) => ({
  type: "user",
  content: [{ type: "text", text: `<background-result kind="subagent" sessionID="ses_worker" state="completed">${body}</background-result>` }],
})
const parentReport = (text: string) => ({ type: "assistant", content: [{ type: "text", text }] })
const tools = {
  type: "assistant",
  content: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "bun test" }, content: "ok" } }],
}
const digest = (messages: readonly unknown[]) =>
  renderParentSummary(messages, { maxChars: 4000, since: currentTurnStart(messages) })

describe("withoutSubagentReports", () => {
  test("blanks a child report in place, keeping turn indices and the parent's own messages", () => {
    const messages = [steer, childReport("all tests pass"), parentReport("I fixed the parser")]
    const filtered = withoutSubagentReports(messages)
    expect(filtered).toHaveLength(messages.length)
    expect(filtered[0]).toBe(steer)
    expect(filtered[2]).toBe(messages[2])
    expect(digest(filtered)).not.toContain("all tests pass")
  })

  test("a folded <subagents> block is stripped too", () => {
    const folded = {
      type: "user",
      content: [
        {
          type: "text",
          text: '<subagents count="1"><subagent sessionID="ses_a">' +
            '<background-result kind="subagent" sessionID="ses_a">worker summary</background-result>' +
            "</subagent></subagents>",
        },
      ],
    }
    expect(digest(withoutSubagentReports([steer, folded]))).toBe("")
  })
})

describe("judge evidence after an idle parent's child wakes it", () => {
  test("a report-only turn has no fresh evidence, so the gate defers before spawning a judge", () => {
    const messages = [steer, childReport("the parser is correct, all tests pass")]
    // The old digest scored the child's summary as the finished turn.
    expect(digest(messages)).toContain("the parser is correct")
    const ctx = withoutSubagentReports(messages)
    const since = currentTurnStart(ctx)
    expect(digest(ctx)).toBe("")
    expect(hasParentReport(ctx, since)).toBe(false)
    expect(evaluationAbstention({
      condition: "all tests pass",
      hasFreshEvidence: Boolean(digest(ctx).trim()),
      activeSessions: false,
      parentActive: false,
      summaryReported: hasParentReport(ctx, since),
    })).toBe("no-fresh-evidence")
  })

  test("a drain with only parent tool work still backs off while the owner has not reported", () => {
    const ctx = withoutSubagentReports([steer, childReport("worker done"), tools])
    const since = currentTurnStart(ctx)
    expect(digest(ctx)).toContain("[tool bash]")
    expect(evaluationAbstention({
      condition: "all tests pass",
      hasFreshEvidence: true,
      activeSessions: false,
      parentActive: true,
      summaryReported: hasParentReport(ctx, since),
    })).toBe("parent-active-no-summary")
  })

  test("a parent's own report beside a child report is still judged", () => {
    const ctx = withoutSubagentReports([steer, childReport("worker detail"), parentReport("I merged the worker's fix and verified it")])
    const since = currentTurnStart(ctx)
    const summary = digest(ctx)
    expect(summary).toContain("I merged the worker's fix and verified it")
    expect(summary).not.toContain("worker detail")
    expect(evaluationAbstention({
      condition: "all tests pass",
      hasFreshEvidence: Boolean(summary.trim()),
      activeSessions: false,
      parentActive: true,
      summaryReported: hasParentReport(ctx, since),
    })).toBeUndefined()
  })

  test("a reply landing during the settle window is judged on the re-read, not the first empty digest", () => {
    // nativeVerdict reads the messages once; an empty digest settles and re-reads before gating, so a
    // parent reply that lands in that window counts as fresh evidence instead of deferring the verdict.
    const first = withoutSubagentReports([steer, childReport("worker done")])
    expect(digest(first)).toBe("")
    const messages = withoutSubagentReports([steer, childReport("worker done"), parentReport("the fix is merged")])
    const since = currentTurnStart(messages)
    const summary = digest(messages)
    expect(summary).toContain("the fix is merged")
    expect(summary).not.toContain("worker done")
    expect(hasParentReport(messages, since)).toBe(true)
    expect(evaluationAbstention({
      condition: "all tests pass",
      hasFreshEvidence: Boolean(summary.trim()),
      activeSessions: false,
      parentActive: false,
      summaryReported: hasParentReport(messages, since),
    })).toBeUndefined()
  })

  test("an array carrying message-like text is not read as a record", () => {
    // Host messages are plain objects; isRecord rejects arrays. An array with an attached text
    // property must pass through untouched instead of being spread into an object clone.
    const arrayWithText = Object.assign([], { text: '<background-result kind="subagent" sessionid="s1">done</background-result>' })
    const kept = withoutSubagentReports([arrayWithText])[0]
    expect(kept).toBe(arrayWithText)
    expect(Array.isArray(kept)).toBe(true)
  })
})

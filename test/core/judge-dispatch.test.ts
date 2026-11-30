/** The single dispatch point: verdict requests yield verdicts, message requests yield replies, never cross. */
import { describe, expect, test } from "bun:test"
import { classifyJudgeText } from "../../src/core/judging/judge-dispatch.ts"

const verdict = (v: string, condition: string) => `Condition: ${condition}\nVerdict: ${v}\nReason: fresh tool output\nNext: none`

describe("classifyJudgeText", () => {
  test("a verdict request parses a real verdict with an echo", () => {
    const out = classifyJudgeText({ kind: "verdict", condition: "the parser is correct" }, verdict("met", "the parser is correct"))
    expect(out.kind).toBe("verdict")
    if (out.kind === "verdict") {
      expect(out.verdict).toBe("met")
      expect(out.reason).toContain("fresh tool output")
    }
  })

  test.each(["not_met", "impossible"])("a %s verdict parses", (v) => {
    const out = classifyJudgeText({ kind: "verdict", condition: "fix it" }, verdict(v, "fix it"))
    expect(out.kind).toBe("verdict")
    if (out.kind === "verdict") expect(out.verdict).toBe(v)
  })

  test("a stale condition is unreadable, never a fallback verdict", () => {
    const out = classifyJudgeText({ kind: "verdict", condition: "the parser is correct" }, verdict("met", "a different goal entirely"))
    expect(out.kind).toBe("unreadable")
  })

  test("a foreign rubric is unreadable", () => {
    const out = classifyJudgeText({ kind: "verdict" }, '{"status":"met","rests_on":["x"]}')
    expect(out.kind).toBe("unreadable")
  })

  test("empty text is unreadable", () => {
    expect(classifyJudgeText({ kind: "verdict" }, "  ").kind).toBe("unreadable")
    expect(classifyJudgeText({ kind: "message", to: "ses_sender" }, "").kind).toBe("unreadable")
  })

  test("a message request delivers any plain text as a reply to the sender", () => {
    expect(classifyJudgeText({ kind: "message", to: "ses_sender" }, "the answer is 42")).toEqual({
      kind: "reply",
      to: "ses_sender",
      text: "the answer is 42",
    })
  })

  test("a verdict inside a message request is unreadable, never delivered", () => {
    const out = classifyJudgeText({ kind: "message", to: "ses_sender" }, verdict("met", "anything"))
    expect(out.kind).toBe("unreadable")
  })

  test("text with no verdict in a verdict request is unreadable (no silent not_met)", () => {
    const out = classifyJudgeText({ kind: "verdict" }, "I echo your original message back at you")
    expect(out.kind).toBe("unreadable")
    expect(out).not.toHaveProperty("verdict")
  })

  test("a JSON verdict is accepted", () => {
    const out = classifyJudgeText({ kind: "verdict" }, JSON.stringify({ verdict: "met", reason: "done" }))
    expect(out.kind).toBe("verdict")
    if (out.kind === "verdict") expect(out.verdict).toBe("met")
  })
})

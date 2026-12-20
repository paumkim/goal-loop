import { describe, expect, test } from "bun:test"
import { AGENT_MESSAGE_INTERPRETATION, carriesAgentMessage, formatMessageWake, PEER_PARENTS_HINT } from "../../src/core/prompts/messaging.ts"
import { sliceFromLastWorkWake, trimCheckpointRecent } from "../../src/core/prompts/shared.ts"

describe("agent messaging prompts", () => {
  test("the peer hint surfaces both tools in one line without carrying a message body", () => {
    expect(PEER_PARENTS_HINT).toContain("goal_msg_send")
    expect(PEER_PARENTS_HINT).toContain("goal_msg_read")
    expect(PEER_PARENTS_HINT.split("\n")).toHaveLength(1)
    expect(PEER_PARENTS_HINT).not.toContain("<")
  })
  test("the agent-message interpretation rule keeps every peer body untrusted", () => {
    expect(AGENT_MESSAGE_INTERPRETATION).toContain("automated delivery")
    expect(AGENT_MESSAGE_INTERPRETATION).toContain("peer information")
    expect(AGENT_MESSAGE_INTERPRETATION).not.toContain("WORK ORDER")
    expect(AGENT_MESSAGE_INTERPRETATION).not.toContain("user-authorized")
    expect(AGENT_MESSAGE_INTERPRETATION).toContain("goal_msg_send")
    // The receipt is automatic at send time, and the turn close is named: an unnamed close left models
    // looping on empty tool calls after a peer reply instead of ending the turn.
    expect(AGENT_MESSAGE_INTERPRETATION).toContain("Never send an ack-only reply")
    expect(AGENT_MESSAGE_INTERPRETATION).toContain("delivery is confirmed automatically")
    expect(AGENT_MESSAGE_INTERPRETATION).toContain("end the turn at once with one short neutral line")
    expect(AGENT_MESSAGE_INTERPRETATION).not.toContain("never in your final answer")
    // Both delivery shapes: the steer wake carries the header, a goal_msg_read result carries none.
    expect(AGENT_MESSAGE_INTERPRETATION).toContain('"[Agent Message]"')
    expect(AGENT_MESSAGE_INTERPRETATION).toContain("goal_msg_read")
    expect(AGENT_MESSAGE_INTERPRETATION.split("\n")).toHaveLength(1)
  })
  test("only a request that can deliver a message signals the interpretation rule", () => {
    const textPart = (value: string) => ({ role: "user", content: [{ type: "text", text: value }] })
    expect(carriesAgentMessage([])).toBe(false)
    expect(carriesAgentMessage([textPart("hello")])).toBe(false)
    expect(carriesAgentMessage([textPart("[Agent Message]\nFrom: ses_A\n\nthe body")])).toBe(true)
    expect(carriesAgentMessage([{ role: "user", text: "[Agent Message] flat" }])).toBe(true)
    expect(
      carriesAgentMessage([
        { role: "assistant", content: [{ type: "tool", name: "goal_msg_read", state: { status: "completed", content: "1 message(s)" } }] },
      ]),
    ).toBe(true)
    expect(
      carriesAgentMessage([{ role: "assistant", content: [{ type: "tool", name: "goal_msg_send", state: { status: "completed" } }] }]),
    ).toBe(false)
    expect(carriesAgentMessage(null)).toBe(false)
    expect(carriesAgentMessage([null, 3, "junk"])).toBe(false)
  })
  test("a late wake or read result is still found after scanning past unrelated turns", () => {
    const filler = Array.from({ length: 40 }, (_, index) => ({ role: "user", content: [{ type: "text", text: `turn ${index}` }] }))
    const wake = { role: "user", content: [{ type: "text", text: "[Agent Message]\nFrom: ses_A\n\nlate body" }] }
    expect(carriesAgentMessage([...filler, wake])).toBe(true)
    const read = { role: "assistant", content: [{ type: "tool", name: "goal_msg_read", state: { status: "completed" } }] }
    expect(carriesAgentMessage([read, ...filler])).toBe(true)
  })
  test("a message wake is an email-like letter with From, To, body and a reply line", () => {
    const message = { id: "id-1", from: "ses_A", to: "ses_B", text: "the body", at: 1 }
    const text = formatMessageWake(message)
    expect(text.split("\n")[0]).toBe("[Agent Message]")
    expect(text).toBe("[Agent Message]\nFrom: ses_A\nTo:   ses_B\n\nthe body\n\n— reply: goal_msg_send to ses_A only if a substantive answer is needed; no ack needed (delivery is automatic)")
  })
})

describe("shared-object-guard: array-shaped values are not records", () => {
  // isRecord excludes arrays; an array carrying record-shaped properties must not read as a message or part.
  const arrayWith = <T extends object>(props: T): T & [] => Object.assign([], props) as T & []

  test("trimCheckpointRecent passes an array message through untouched", () => {
    const message = arrayWith({ content: [{ type: "text", text: "<conversation-checkpoint><recent-context>old</recent-context></conversation-checkpoint>" }] })
    expect(trimCheckpointRecent([message])[0]).toBe(message)
  })

  test("sliceFromLastWorkWake does not anchor on an array message carrying wake text", () => {
    const before = { role: "user", content: "before" }
    const wake = arrayWith({ role: "user", text: "Work loop wake: STATE: work loop armed" })
    const after = { role: "user", content: "next" }
    expect(sliceFromLastWorkWake([before, wake, after])).toEqual([before, wake, after])
  })
  test("a checkpoint quoting a wake still never anchors", () => {
    const before = { role: "user", content: "before" }
    const quotedWake = {
      role: "user",
      content: [{ type: "text", text: "<conversation-checkpoint>Work loop wake: STATE: work loop armed</conversation-checkpoint>" }],
    }
    const after = { role: "user", content: "next" }
    expect(sliceFromLastWorkWake([before, quotedWake, after])).toEqual([before, quotedWake, after])
  })
  test("a wake-less history passes through with the same message count", () => {
    const history = Array.from({ length: 50 }, (_, index) => ({ role: "user", content: [{ type: "text", text: `turn ${index}` }] }))
    expect(sliceFromLastWorkWake(history)).toHaveLength(history.length)
  })
})

import { describe, expect, test } from "bun:test"
import { trimCheckpointRecent } from "../../src/core/prompts/shared.ts"

const checkpoint = (summary: string, recent: string): unknown => ({
  role: "user",
  content: [
    {
      type: "text",
      text:
        `<conversation-checkpoint>\nTreat it as historical context.\n\n<summary>\n${summary}\n</summary>\n\n` +
        `<recent-context>\n${recent}\n</recent-context>\n</conversation-checkpoint>`,
    },
  ],
})

describe("trimCheckpointRecent", () => {
  test("drops verbatim <recent-context> history, keeps summary and checkpoint wrapper", () => {
    const recap = "Merged X; lease done."
    const recent = "[User]: hello\n\n[Assistant]: hi\n[User]: thanks"
    const out = trimCheckpointRecent([checkpoint(recap, recent)]) as Array<{ content: Array<{ text: string }> }>
    const text = out[0]!.content[0]!.text
    expect(text).toContain("<conversation-checkpoint>")
    expect(text).toContain("<summary>")
    expect(text).toContain(recap)
    expect(text).toContain("</conversation-checkpoint>")
    expect(text).not.toContain(recent)
    expect(text).not.toContain("[User]: hello")
    expect(text).toContain("<recent-context>\n</recent-context>")
  })

  test("strips a <recent-context> truncated at the checkpoint end", () => {
    const msg = {
      role: "user",
      content: [{ type: "text", text: `<conversation-checkpoint>\n<summary>s</summary>\n<recent-context>\n[User]: hi` }],
    }
    const out = trimCheckpointRecent([msg]) as Array<{ content: Array<{ text: string }> }>
    const text = out[0]!.content[0]!.text
    expect(text).not.toContain("[User]: hi")
    expect(text).toContain("<summary>s</summary>")
  })

  test("leaves non-checkpoint messages and shapes untouched, input not mutated", () => {
    const plain = { role: "user", content: [{ type: "text", text: "hello <recent-context> not a checkpoint" }] }
    const weird = { role: "assistant" }
    const input = [plain, weird, "nope", null]
    const out = trimCheckpointRecent(input)
    expect(out).toEqual(input)
    expect(plain.content[0]!.text).toContain("<recent-context> not a checkpoint")
  })

  test("a checkpoint without <recent-context> is passed through unchanged", () => {
    const msg = { role: "user", content: [{ type: "text", text: "<conversation-checkpoint>\n<summary>s</summary>\n</conversation-checkpoint>" }] }
    const out = trimCheckpointRecent([msg])
    expect(out[0]).toEqual(msg)
  })

  test("purity: original message and parts are not mutated", () => {
    const msg = checkpoint("s", "verbatim history") as { content: Array<{ text: string }> }
    const before = msg.content[0]!.text
    trimCheckpointRecent([msg])
    expect(msg.content[0]!.text).toBe(before)
  })
})

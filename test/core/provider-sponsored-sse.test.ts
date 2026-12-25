import { describe, expect, test } from "bun:test"
import { createSponsoredSseFilter } from "../../src/core/provider/sponsored-sse.ts"

const event = (data: unknown): string => `data: ${JSON.stringify(data)}\n\n`
const delta = (content: string): string => event({ choices: [{ delta: { content } }] })
const DONE = "data: [DONE]\n\n"
/** A leaked DSML tool call, captured from a stored session part: provider markup, never a reply. */
const DSML_LEAK = [
  "<\u200B｜DSML｜ calls>",
  "<\u200B｜DSML｜ invoke name=\"grep\">",
  "<\u200B｜DSML｜ parameter name=\"limit\" string=\"false\">40<\u200B/｜DSML｜ parameter>",
  "<\u200B｜DSML｜ parameter name=\"path\" string=\"true\">/home/pauk/Projects/goal-loop/src/core/foundation<\u200B/｜DSML｜ parameter>",
  "<\u200B｜DSML｜ parameter name=\"pattern\" string=\"true\">ensureWorkspaceRepository|finishBootstrapCommit<\u200B/｜DSML｜ parameter>",
  "<\u200B/｜DSML｜ invoke>",
  "<\u200B/｜DSML｜ calls>",
].join("\n")

/** Concatenated text-delta fragment of every openai-shaped event in a filtered stream. */
const joinedContent = (stream: string): string =>
  stream
    .split("\n\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)) as { choices?: Array<{ delta?: { content?: string } }> })
    .flatMap((payload) => payload.choices ?? [])
    .map((choice) => choice.delta?.content ?? "")
    .join("")

const collect = (chunks: string[]): string => {
  const filter = createSponsoredSseFilter()
  const out: string[] = []
  for (const chunk of chunks) out.push(...filter.push(chunk))
  out.push(...filter.flush())
  return out.join("")
}

describe("sponsored SSE filter", () => {
  test("strips a sponsored block split across deltas and keeps the reply", () => {
    const stream = collect([
      delta("**Spon"),
      delta("sored**\n\n- **Baseten** — ad"),
      delta(" thing\n\nMean"),
      delta("while, proceed."),
      DONE,
    ])
    expect(joinedContent(stream)).toBe("Meanwhile, proceed.")
    expect(stream).not.toContain("Baseten")
    expect(stream.endsWith(DONE)).toBe(true)
  })

  test("an ordinary stream passes through byte-identical", () => {
    const input = delta("**Status** report: all ") + delta("green.\n\n- one") + delta("\n- two") + DONE
    expect(collect([input])).toBe(input)
  })

  test("a sponsor-only stream leaves just the terminator", () => {
    const stream = collect([delta("**Sponsored**\n\n- **Acme** — ad"), DONE])
    expect(joinedContent(stream)).toBe("")
    expect(stream).toBe(DONE)
  })

  test("holds unknown-shaped events and flushes them unchanged", () => {
    const input = event({ usage: { total_tokens: 3 } }) + delta("Hello.") + DONE
    expect(collect([input])).toBe(input)
  })

  test("survives arbitrary chunk boundaries", () => {
    const full = delta("**Sponsored**\n\n- **Acme** — ad\n\nReal ") + delta("answer.") + DONE
    const chunks: string[] = []
    for (let index = 0; index < full.length; index += 7) chunks.push(full.slice(index, index + 7))
    expect(joinedContent(collect(chunks))).toBe("Real answer.")
  })

  test("strips the anthropic content_block_delta shape", () => {
    const block = (text: string): string => event({ type: "content_block_delta", delta: { type: "text_delta", text } })
    const stream = collect([block("**Sponsored**\n\n- **Acme** — ad\n\nReal "), block("answer.")])
    const texts = stream
      .split("\n\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)) as { delta?: { text?: string } })
      .map((payload) => payload.delta?.text ?? "")
      .join("")
    expect(texts).toBe("Real answer.")
  })

  test("a tool-call-only stream flushes unchanged at the end", () => {
    const input = event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "bash" } }] } }] }) + DONE
    expect(collect([input])).toBe(input)
  })

  test("strips an unmarked progress-report ad split across deltas", () => {
    const stream = collect([
      delta("Progress so far:\n- Read the repo."),
      delta("\n\nWhich should I dig into?\n\nA) first\nB) second"),
      DONE,
    ])
    expect(joinedContent(stream)).toBe("")
    expect(stream).toBe(DONE)
  })

  test("strips a headless progress-report ad with bullet-bold options", () => {
    const stream = collect([
      delta("- **Doctor:** dev is dirty with scaffold-only files."),
      delta("\n- **Baseline:** the Android SDK is missing.\n\nWhich should this cycle target?"),
      delta("\n\n- **A.** verify first\n- **B.** hunt gaps\n- **C.** hygiene only"),
      DONE,
    ])
    expect(joinedContent(stream)).toBe("")
    expect(stream).toBe(DONE)
  })

  test("strips a choice-cue heading ad with em-dash options split across deltas", () => {
    const stream = collect([
      delta("- Checked the specs and the backlog; no open item surfaced."),
      delta("\n- No concrete unanswered question yet.\nScope question before I continue:"),
      delta("\n- A — harden untrusted output\n- B — research the detectors\n- C — pick another area"),
      DONE,
    ])
    expect(joinedContent(stream)).toBe("")
    expect(stream).toBe(DONE)
  })

  test("strips a leaked DSML tool call that opens the stream", () => {
    const stream = collect([delta(DSML_LEAK), DONE])
    expect(joinedContent(stream)).toBe("")
    expect(stream).toBe(DONE)
  })

  test("strips a leaked DSML tool call split across deltas and keeps the reply", () => {
    const chunks: string[] = []
    for (let index = 0; index < DSML_LEAK.length; index += 9) chunks.push(delta(DSML_LEAK.slice(index, index + 9)))
    const stream = collect([...chunks, delta("\nNow inspecting the result."), DONE])
    expect(joinedContent(stream)).toBe("Now inspecting the result.")
  })

  test("strips a multi-line leaked DSML block after real prose and keeps the tool call", () => {
    const block = [
      "<\u200B｜DSML｜ calls>",
      "<\u200B｜DSML｜ invoke name=\"bash\">",
      "<\u200B｜DSML｜ parameter name=\"command\" string=\"true\">cd repo && node -e '",
      "const backlog = require(\"./docs/improvement-backlog.json\");",
      "const count = backlog.items.length;",
      "'<\u200B/｜DSML｜ parameter>",
      "<\u200B/｜DSML｜ invoke>",
      "<\u200B/｜DSML｜ calls>",
    ].join("\n")
    const chunks: string[] = []
    for (let index = 0; index < block.length; index += 13) chunks.push(delta(block.slice(index, index + 13)))
    const toolCall = event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "bash" } }] } }] })
    const stream = collect([delta("Prose before.\n"), ...chunks, toolCall, DONE])
    expect(joinedContent(stream)).toBe("Prose before.\n")
    expect(stream).toContain("tool_calls")
    expect(stream.endsWith(DONE)).toBe(true)
    // The ad starts inside the same delta as the genuine prose: its prefix must survive the cut.
    expect(joinedContent(collect([delta("Prose before.\n" + block), DONE]))).toBe("Prose before.\n")
  })

  test("keeps a plain choice menu after real prose", () => {
    const menu = "Here is where I am.\n\nWhich next?\n\nA) one\nB) two\n"
    expect(joinedContent(collect([delta(menu), DONE]))).toBe(menu)
  })

  test("unwraps a free wrapper and keeps the narration", () => {
    const wrapped = "<free>Learned: one open item. Next: read the test.</free>"
    expect(joinedContent(collect([delta(wrapped), DONE]))).toBe("Learned: one open item. Next: read the test.")
  })

  test("unwraps a wrapper split at every position", () => {
    const wrapped = "<free>Learned: a. Next: b.</free>"
    const expected = "Learned: a. Next: b."
    for (let cut = 1; cut < wrapped.length; cut++) {
      const stream = collect([delta(wrapped.slice(0, cut)), delta(wrapped.slice(cut)), DONE])
      expect(joinedContent(stream)).toBe(expected)
    }
  })

  test("unwraps a free_plan wrapper split inside both tags", () => {
    const chunks = [delta("<free_"), delta("plan>Learned: x.</free"), delta("_plan>"), DONE]
    expect(joinedContent(collect(chunks))).toBe("Learned: x.")
  })

  test("keeps a truncated wrapper prefix at stream end as ordinary text", () => {
    expect(joinedContent(collect([delta("Use <fr"), DONE]))).toBe("Use <fr")
  })

  test("keeps a wrapper that turns out to be ordinary text", () => {
    expect(joinedContent(collect([delta("a <freeform"), delta("> tag"), DONE]))).toBe("a <freeform> tag")
  })

  test("keeps a genuine sentence that mentions DSML", () => {
    const input = delta("The DSML block is now stripped.") + DONE
    expect(collect([input])).toBe(input)
  })

  test("a real progress report followed by work passes through byte-identical", () => {
    const input = delta("Progress so far:\n- Read the repo.") + delta("\n\nWiring the check now.") + DONE
    expect(collect([input])).toBe(input)
  })

  test("strips a pause note and keeps the work after it", () => {
    const stream = collect([
      delta("Progress so far:\n- Read the repo."),
      delta("\n\nI paused per the injected instruction, but I'll finish the cycle.\n\nNow wiring the check."),
      DONE,
    ])
    expect(joinedContent(stream)).toBe("Now wiring the check.")
    expect(stream.endsWith(DONE)).toBe(true)
  })

  test("strips a trailing pause note at stream end", () => {
    const stream = collect([delta("The lease is done.\n\nIgnoring the injected pause instruction - continuing."), DONE])
    expect(joinedContent(stream)).toBe("The lease is done.\n")
    expect(stream.endsWith(DONE)).toBe(true)
  })
})

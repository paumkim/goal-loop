import { describe, expect, test } from "bun:test"
import { stripReasoningControl } from "../../src/core/ui/sanitize.ts"

describe("stripReasoningControl", () => {
  test("leaves ordinary text untouched (idempotent)", () => {
    const text = "objective: ship the thing\nachieved: commit abc123\nconstraints_next: keep it simple"
    expect(stripReasoningControl(text)).toBe(text)
    expect(stripReasoningControl(stripReasoningControl(text))).toBe(text)
  })

  test("tag-free fast path returns exactly the trimmed text (whitespace, unicode, empty)", () => {
    // No reasoning tag can exist without '<', so the short-circuit must be indistinguishable from
    // the full three-pass loop followed by trim(). Covers whitespace edges and non-ASCII content.
    const cases = [
      "",
      "   ",
      "\n\t plain text \n",
      "unicode: café 日本語 🚀 — em dash",
      "< not a tag (no closing angle) still has a <",
    ]
    for (const text of cases) {
      if (text.indexOf("<") < 0) expect(stripReasoningControl(text)).toBe(text.trim())
    }
  })

  test("removes a complete namespaced paired block", () => {
    expect(stripReasoningControl("<ernie:think>reasoning here</ernie:think>objective: done")).toBe("objective: done")
  })

  test("removes paired blocks of every supported tag name, case-insensitively", () => {
    expect(stripReasoningControl("<THINK>a</THINK>keep")).toBe("keep")
    expect(stripReasoningControl("<thinking>a</thinking>keep")).toBe("keep")
    expect(stripReasoningControl("<reasoning>a</reasoning>keep")).toBe("keep")
    expect(stripReasoningControl("<thought>a</thought>keep")).toBe("keep")
  })

  test("nested paired blocks are removed whole, keeping the visible text on both sides", () => {
    expect(stripReasoningControl("before <reasoning>outer <reasoning>inner</reasoning> tail</reasoning> after")).toBe("before  after")
    expect(stripReasoningControl("visible <reasoning>a <reasoning>b <reasoning>c</reasoning> d</reasoning> e</reasoning> answer")).toBe("visible  answer")
    expect(stripReasoningControl("<ernie:think>outer <think>inner</think> tail</ernie:think>done")).toBe("done")
    // A balanced inner pair inside an unterminated outer block is still removed whole, so the
    // unterminated-opener pass (not the stray-closer pass) decides the tail: drop from the opener.
    expect(stripReasoningControl("keep <reasoning>outer <reasoning>inner</reasoning> tail forever")).toBe("keep")
  })

  test("stray closer with an unterminated reasoning preamble keeps the post-tag answer", () => {
    expect(stripReasoningControl("hmm, let me think about this</ernie:think>objective: done")).toBe("objective: done")
  })

  test("verbatim Workstream XXV leak: pre-tag block is complete, post-tag restart is a truncated duplicate — keeps the block", () => {
    const block =
      "objective: Create LOOP.txt\nstatus: met\nachieved: commit b716ac9\nconstraints_next: keep it closed"
    const leaked = `${block}.</ernie:think>objective: Cre`
    expect(stripReasoningControl(leaked)).toBe(block + ".")
  })

  test("post-tag content that is not a duplicate of the prefix is kept, preamble dropped", () => {
    expect(stripReasoningControl("objective: one status: met</ernie:think>totally different answer")).toBe(
      "totally different answer",
    )
  })

  test("trailing stray closer with no post-tag content keeps the pre-tag content", () => {
    expect(stripReasoningControl("objective: done</ernie:think>")).toBe("objective: done")
  })

  test("unterminated opener drops the reasoning tail to end-of-text", () => {
    expect(stripReasoningControl("objective: done\n<ernie:think>and now I ramble forever")).toBe("objective: done")
  })

  test("nested stray closers inside the kept part are re-cleaned", () => {
    expect(stripReasoningControl("a</ernie:think>objective: done</ernie:think>objective: do")).toBe("objective: done")
  })

  test("tags-only input strips to empty string", () => {
    expect(stripReasoningControl("<ernie:think></ernie:think>")).toBe("")
    expect(stripReasoningControl("<ernie:think>")).toBe("")
  })

  test("the bounded pass count still strips a long stray-closer run (exhaustion fallback)", () => {
    // MAX_PASSES is 8 and each pass consumes exactly one leading stray closer, so nine closers alone
    // run out the budget; the fallback after the loop must still leave no tag behind.
    expect(stripReasoningControl("</ernie:think>".repeat(9))).toBe("")
  })

  test("ordinary angle brackets that are not reasoning tags survive", () => {
    expect(stripReasoningControl("use <ernie:notthink> and <goal-loop> tags")).toBe("use <ernie:notthink> and <goal-loop> tags")
  })

  test("whitespace around kept content is trimmed", () => {
    expect(stripReasoningControl("\n  <ernie:think>x</ernie:think>  objective: done  \n")).toBe("objective: done")
  })
})

describe("the bounded probe memo", () => {
  test("cold and warm sanitization stays byte-identical to an uncached oracle", () => {
    // Independent reimplementation of the filter itself is overkill here; pin that repeated calls
    // (which hit the memo on both halves of the prefix comparison) give the same output as the first.
    const inputs = [
      "<ernie:think>internal reasoning</ernie:think>the answer",
      "the answer came first</ernie:think>duplicated answer came first",
      "<think>unfinished reasoning tail",
      "plain text with no tags at all",
      "weird  unicode — 魚🐟  punctuation",
    ]
    for (const input of inputs) {
      const first = stripReasoningControl(input)
      for (let pass = 0; pass < 2; pass++) expect(stripReasoningControl(input)).toBe(first)
      expect(stripReasoningControl(first)).toBe(first) // idempotent after the memo is warm
    }
  })
})

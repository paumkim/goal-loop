import { describe, expect, test } from "bun:test"

interface Chunk {
  readonly page: string
  readonly heading: string
  readonly anchor: string
  readonly text: string
}

interface Hit {
  readonly chunk: Chunk
  readonly score: number
}

interface Core {
  readonly splitSentences: (text: string) => string[]
  readonly splitLong: (text: string) => string[]
  readonly buildPrompt: (question: string, hits: readonly Hit[]) => string
  readonly bestSentence: (text: string, terms: ReadonlySet<string>) => string
  readonly passageLines: (question: string, hits: readonly Hit[]) => string
  readonly sourceHref: (page: unknown, anchor: unknown, base: string) => string
}

// A variable specifier keeps TypeScript from resolving the browser .js file as a module.
const MODULE: string = "../../docs/assistant.js"
await import(MODULE)
const core = (globalThis as unknown as { GoalLoopAssistantCore: Core }).GoalLoopAssistantCore

const hit = (heading: string, text: string, page = "runtime.html", anchor = ""): Hit => ({
  chunk: { page, heading, anchor, text },
  score: 1,
})

describe("docs assistant sentence splitting", () => {
  test("keeps the text before the first boundary", () => {
    expect(core.splitSentences("e.g. a leading fragment. Then a sentence.")).toEqual([
      "e.g.",
      "a leading fragment.",
      "Then a sentence.",
    ])
  })

  test("a decimal is not a boundary", () => {
    expect(core.splitSentences("Version 3.5 is stable.")).toEqual(["Version 3.5 is stable."])
  })

  test("splits after a run of terminators", () => {
    expect(core.splitSentences("Really?! Yes.")).toEqual(["Really?!", "Yes."])
  })

  test("text without punctuation is one sentence", () => {
    expect(core.splitSentences("plain words only")).toEqual(["plain words only"])
  })

  test("empty text stays one empty sentence", () => {
    expect(core.splitSentences("")).toEqual([""])
  })
})

describe("docs assistant long-block splitting", () => {
  const sentence = (letter: string) => letter.repeat(600) + "."

  test("a short block stays one part", () => {
    expect(core.splitLong("one short block")).toEqual(["one short block"])
  })

  test("packs sentences into parts under the chunk cap", () => {
    expect(core.splitLong(sentence("a") + " " + sentence("b"))).toEqual([sentence("a"), sentence("b")])
  })

  test("hard-slices a single sentence longer than the cap", () => {
    expect(core.splitLong("x".repeat(2000)).map((part) => part.length)).toEqual([900, 900, 200])
  })

  test("a trailing boundary leaves no empty part", () => {
    expect(core.splitLong(sentence("a") + " " + sentence("b") + " ")).toEqual([sentence("a"), sentence("b")])
  })
})

describe("docs assistant prompt building", () => {
  const hits = [
    hit("Models", "The work model rotates.", "config.html", "models"),
    hit("Wake", "The watcher wakes after idle."),
  ]

  test("numbers excerpts and keeps their citation anchors", () => {
    const prompt = core.buildPrompt("how does it work?", hits)
    expect(prompt).toMatch(/^You are the goal-loop docs assistant\./)
    expect(prompt).toContain("[1] Models (config.html#models)\nThe work model rotates.")
    expect(prompt).toContain("[2] Wake (runtime.html)\nThe watcher wakes after idle.")
    expect(prompt).toMatch(/Question: how does it work\?$/)
  })
})

describe("docs assistant citation URLs", () => {
  const base = "https://docs.example/index.html";

  test("keeps relative and same-origin HTTP(S) citations", () => {
    expect(core.sourceHref("config.html", "install", base)).toBe("https://docs.example/config.html#install");
    expect(core.sourceHref("https://docs.example/runtime.html", "", base)).toBe("https://docs.example/runtime.html");
  });

  test("rejects script, data, and cross-origin citations", () => {
    for (const page of [
      "javascript:globalThis.__pentest=1",
      "data:text/html,<script>alert(1)</script>",
      "https://evil.example/x.html",
      "//evil.example/x.html",
      "blob:https://docs.example/id",
    ]) expect(core.sourceHref(page, "", base)).toBe("");
  });

  test("rejects malformed and non-string sources", () => {
    expect(core.sourceHref(null, "", base)).toBe("");
    expect(core.sourceHref("http://[::1", "", base)).toBe("");
  });
});

describe("docs assistant fallback passages", () => {
  test("picks the sentence with the most query terms", () => {
    const terms = new Set(["wake", "idle"])
    expect(core.bestSentence("The queue retries on failure. The wake timer is idle-gated.", terms)).toBe(
      "The wake timer is idle-gated.",
    )
  })

  test("falls back to the first sentence when nothing matches", () => {
    expect(core.bestSentence("First one. Second one.", new Set(["absent"]))).toBe("First one.")
  })

  test("caps at three hits and names each heading", () => {
    const hits = [hit("One", "Alpha."), hit("Two", "Beta."), hit("Three", "Gamma."), hit("Four", "Delta.")]
    const lines = core.passageLines("alpha beta gamma delta", hits).split("\n")
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe("• Alpha. (One)")
    expect(lines[2]).toBe("• Gamma. (Three)")
    expect(lines.join("\n")).not.toContain("Delta.")
  })

  test("no hits is an empty passage", () => {
    expect(core.passageLines("anything", [])).toBe("")
  })
})

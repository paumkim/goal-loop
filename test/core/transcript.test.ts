import { describe, expect, test } from "bun:test"
import { currentTurnStart, hasParentReport, renderParentSummary, renderTranscript, withoutSubagentReports } from "../../src/core/judging/transcript.ts"

describe("renderTranscript", () => {
  const messages = [
    { type: "user", text: "make tests pass" },
    {
      type: "assistant",
      content: [
        { type: "text", text: "Running tests." },
        { type: "tool", name: "shell", state: { status: "completed", input: { command: "bun test" }, content: [{ type: "text", text: `${"noise\n".repeat(2000)}12 pass 0 fail` }] } },
      ],
    },
    { type: "synthetic", text: "<goal-continuation>keep going</goal-continuation>" },
    { type: "assistant", content: [{ type: "tool", name: "edit", state: { status: "error", input: {}, error: { message: "file locked" } } }] },
  ]
  test("keeps tool output tails and errors", () => {
    const text = renderTranscript(messages, { maxChars: 8_000 })
    expect(text).toContain("12 pass 0 fail")
    expect(text).toContain("[tool edit FAILED]")
    expect(text).toContain("file locked")
    expect(text.indexOf("USER")).toBeLessThan(text.indexOf("NOTE"))
  })
  test("respects the budget, newest first", () => {
    const text = renderTranscript(messages, { maxChars: 300 })
    expect(text.length).toBeLessThan(600)
    expect(text).toContain("file locked")
    expect(text).toContain("earlier messages omitted")
  })
  test("renders a tool that has not finished as pending or running, with its args", () => {
    const text = renderTranscript(
      [
        { type: "assistant", content: [{ type: "tool", name: "bash", state: { status: "running", input: { command: "bun test" } } }] },
        { type: "assistant", content: [{ type: "tool", name: "edit", state: { input: {} } }] },
      ],
      { maxChars: 8_000 },
    )
    expect(text).toContain("[tool bash running] command: bun test")
    expect(text).toContain("[tool edit pending]")
  })
  test("renders shell, compaction, system and unknown host messages by kind", () => {
    const text = renderTranscript(
      [
        { type: "system", text: "system noise" },
        { type: "compaction", status: "in_progress", summary: "half-written" },
        { type: "compaction", status: "completed", summary: "the earlier story" },
        { type: "shell", command: "ls", exit: 0, output: { output: "a.txt" } },
        { type: "shell", command: "no-exit", output: {} },
        { type: "mystery", text: "a future schema" },
      ],
      { maxChars: 8_000 },
    )
    expect(text).toContain("EARLIER CONTEXT (summary):\nthe earlier story")
    expect(text).toContain("[user shell] ls (exit 0)\na.txt")
    expect(text).toContain("[user shell] no-exit (exit ?)")
    expect(text).not.toContain("half-written")
    expect(text).not.toContain("system noise")
    expect(text).not.toContain("a future schema")
  })
  test("truncation never splits an astral surrogate pair at any cut boundary", () => {
    const rocket = "\uD83D\uDE80" // 🚀 — two UTF-16 code units
    // Fails on any lone surrogate: a high not followed by a low, or a low not preceded by one.
    const wellFormed = (t: string) => {
      for (let i = 0; i < t.length; i++) {
        const c = t.charCodeAt(i)!
        if (c >= 0xd800 && c <= 0xdbff) {
          const lo = t.charCodeAt(i + 1) ?? 0
          expect(lo >= 0xdc00 && lo <= 0xdfff).toBe(true)
          i++
        } else {
          expect(c < 0xd800 || c > 0xdfff).toBe(true)
        }
      }
      expect(() => encodeURIComponent(t)).not.toThrow() // URIError on any lone surrogate
    }
    const toolOutput = `${"a".repeat(100)}${rocket}${"b".repeat(100)}` // pair at indices 100/101
    const astralMessages = [
      { type: "user", text: `ship ${rocket} now` }, // head() cut can land between its high/low
      {
        type: "assistant",
        content: [{ type: "tool", name: "shell", state: { status: "completed", input: {}, content: [{ type: "text", text: toolOutput }] } }],
      },
    ]
    // Sweep the per-tool cap: front=101 (head cut right after the high surrogate) lands at maxToolChars=404;
    // tail start=101 (lone low surrogate) lands near maxToolChars=134. The user-text head cut lands near cap=6.
    for (let cap = 1; cap <= 500; cap++) {
      wellFormed(renderTranscript(astralMessages, { maxChars: 100_000, maxToolChars: cap }))
    }
    // Sweep the whole-transcript budget: a single oversized block is cut via headTailUtf8(block, maxChars),
    // whose tail start lands on the embedded pair near maxChars=134.
    for (let budget = 1; budget <= 320; budget++) {
      wellFormed(renderTranscript(astralMessages, { maxChars: budget }))
    }
    // Not vacuous: small caps really do cut, and the pair survives intact when nothing is cut.
    const cut = renderTranscript(astralMessages, { maxChars: 100_000, maxToolChars: 20 })
    expect(cut).toContain("chars cut]")
    const whole = renderTranscript(astralMessages, { maxChars: 100_000 })
    expect(whole).toContain(rocket)
  })
  test("a corrupt per-tool budget falls back to a bounded marker, never the whole output", () => {
    // The cap helpers clamp a non-finite index instead of letting NaN propagate: a NaN
    // budget used to make the tail start at NaN, which slice() reads as 0 and so emitted
    // the entire tool output beside the marker. A corrupt budget must stay bounded.
    const toolOutput = `${"a".repeat(50)}${"\uD83D\uDE80"}${"b".repeat(50)}`
    const messages = [
      {
        type: "assistant",
        content: [{ type: "tool", name: "shell", state: { status: "completed", input: {}, content: [{ type: "text", text: toolOutput }] } }],
      },
    ]
    const text = renderTranscript(messages, { maxChars: 10_000, maxToolChars: Number.NaN })
    expect(text).toContain("chars cut]")
    expect(text).not.toContain(toolOutput)
  })
})

describe("renderParentSummary: native evaluator gets fresh tool evidence, not stale conditions", () => {
  const messages = [
    { type: "user", text: "fix the failing tests" },
    {
      type: "synthetic",
      text: '<subagent sessionID="ses_old" state="completed" description="Judge goal condition">{"verdict":"not_met","reason":"fix the failing tests"}</subagent>',
      metadata: { source: "subagent", agent: "evaluator" },
    },
    { type: "synthetic", text: '<goal-continuation turn="3">Evaluator: goal-loop was created, planned, or installed</goal-continuation>' },
    {
      type: "assistant",
      content: [
        { type: "text", text: "I am narrating an old condition: coordinator rules exist in the tree" },
        { type: "tool", name: "bash", state: { status: "completed", input: { command: "bun status" }, content: [{ type: "text", text: "dirty" }] } },
      ],
    },
    {
      type: "assistant",
      content: [
        { type: "text", text: "The work is done and verified; see the test run below." },
        { type: "tool", name: "bash", state: { status: "completed", input: { command: "bun test" }, content: [{ type: "text", text: "12 pass 0 fail" }] } },
      ],
    },
  ]

  test("keeps tool evidence and the final report, drops stale conditions and prior verdicts", () => {
    const text = renderParentSummary(messages, { maxChars: 4_000 })
    expect(text).toContain("command: bun test")
    expect(text).toContain("12 pass 0 fail")
    expect(text).toContain("[parent report] The work is done and verified")
    expect(text).not.toContain("fix the failing tests")
    expect(text).not.toContain("goal-loop was created")
    expect(text).not.toContain("coordinator rules")
    expect(text).not.toContain("<subagent")
    expect(text).not.toContain("I am narrating")
  })

  test("returns empty when the worker produced no tool evidence", () => {
    expect(renderParentSummary([{ type: "user", text: "just talk" }], { maxChars: 4_000 })).toBe("")
  })

  test("respects a small budget with the newest tool evidence first", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      type: "assistant",
      content: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: `cmd-${i}` }, content: [{ type: "text", text: `output-${i}` }] } }],
    }))
    const text = renderParentSummary(many, { maxChars: 400 })
    expect(text).toContain("cmd-9")
    expect(text.length).toBeLessThan(1_000)
  })

  test("drops the evaluator's own delegation task call — the judge must not score its own armed prompt", () => {
    const messages = [
      {
        type: "assistant",
        content: [
          { type: "tool", name: "task", state: { status: "running", input: { agent: "evaluator", description: "Judge goal condition", prompt: "Judge the goal condition and return the verdict JSON." } } },
        ],
      },
    ]
    expect(renderParentSummary(messages, { maxChars: 4_000 })).toBe("")
  })

  test("keeps a pure-text reply as evidence for a communication goal", () => {
    const messages = [
      { type: "assistant", content: [{ type: "reasoning", text: "the goal says reply hi" }, { type: "text", text: "hi" }] },
    ]
    expect(renderParentSummary(messages, { maxChars: 4_000 })).toContain("hi")
  })

  test("renders a failed tool's error, falling back to its content text", () => {
    const messages = [
      {
        type: "assistant",
        content: [
          { type: "tool", name: "edit", state: { status: "error", input: { filePath: "src/a.ts" }, error: { message: "file locked" } } },
          { type: "tool", name: "read", state: { status: "error", input: { path: "b.ts" }, content: [{ type: "text", text: "ENOENT" }] } },
          { type: "tool", name: "bash", state: { status: "running", input: { command: "bun test" } } },
        ],
      },
    ]
    const text = renderParentSummary(messages, { maxChars: 4_000 })
    expect(text).toContain("[tool edit FAILED] filePath: src/a.ts")
    expect(text).toContain("file locked")
    expect(text).toContain("[tool read FAILED] path: b.ts")
    expect(text).toContain("ENOENT")
    expect(text).toContain("[tool bash running] command: bun test")
  })

  test("a first block larger than the budget is cut to the budget, never returned whole", () => {
    const big = "x".repeat(5_000)
    const messages = [
      {
        type: "assistant",
        content: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "cat big" }, content: [{ type: "text", text: big }] } }],
      },
    ]
    const text = renderParentSummary(messages, { maxChars: 200, maxToolChars: 200 })
    expect(text).toContain("chars cut]")
    expect(text).not.toContain(big)
    expect(text.length).toBeLessThan(300)
  })

  test("keeps the parent's final report beside tool work, but drops earlier narration", () => {
    const messages = [
      {
        type: "assistant",
        content: [
          { type: "text", text: "I am narrating an old condition: dogfood merge to main" },
          { type: "tool", name: "bash", state: { status: "completed", input: { command: "bun test" }, content: [{ type: "text", text: "12 pass 0 fail" }] } },
        ],
      },
      {
        type: "assistant",
        content: [
          { type: "text", text: "The target lease is already landed; these tools confirm unrelated work." },
          { type: "tool", name: "bash", state: { status: "completed", input: { command: "git status" }, content: [{ type: "text", text: "clean" }] } },
        ],
      },
    ]
    const text = renderParentSummary(messages, { maxChars: 4_000 })
    expect(text).toContain("12 pass 0 fail")
    expect(text).toContain("[parent report] The target lease is already landed")
    expect(text).not.toContain("dogfood merge")
  })

  test("keeps the last text-bearing report when the turn ends on a tool-only assistant message", () => {
    const messages = [
      {
        type: "assistant",
        content: [
          { type: "text", text: "I am narrating an old condition: dogfood merge to main" },
          { type: "tool", name: "bash", state: { status: "completed", input: { command: "bun status" }, content: [{ type: "text", text: "dirty" }] } },
        ],
      },
      {
        type: "assistant",
        content: [
          { type: "text", text: "The target lease is already landed; these tools confirm unrelated work." },
          { type: "tool", name: "bash", state: { status: "completed", input: { command: "git status" }, content: [{ type: "text", text: "clean" }] } },
        ],
      },
      {
        // The turn ends on a tool-only assistant message: the closing report is in the previous one.
        type: "assistant",
        content: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "bun test" }, content: [{ type: "text", text: "12 pass 0 fail" }] } }],
      },
    ]
    const text = renderParentSummary(messages, { maxChars: 4_000 })
    expect(text).toContain("12 pass 0 fail")
    expect(text).toContain("[parent report] The target lease is already landed")
    expect(text).not.toContain("dogfood merge")
  })
})

describe("the judge's digest starts at the current turn", () => {
  const reply = (text: string) => ({ type: "assistant", content: [{ type: "text", text }] })

  test("uses the <goal> kickoff when no steer was written yet", () => {
    const messages = [reply("pre goal chatter"), { type: "user", text: "<goal>reply: hi</goal>" }, reply("hi")]
    expect(currentTurnStart(messages)).toBe(2)
    expect(renderParentSummary(messages, { maxChars: 4_000, since: currentTurnStart(messages) })).toBe("hi")
  })

  test("uses the newest goal continuation, not an older one", () => {
    const messages = [
      { type: "user", text: "<goal>reply: hi</goal>" },
      reply("first attempt"),
      { type: "synthetic", text: '<goal-continuation turn="2">Evaluator: not met</goal-continuation>', metadata: { source: "goal", turn: 2 } },
      reply("second attempt"),
    ]
    expect(currentTurnStart(messages)).toBe(3)
    const text = renderParentSummary(messages, { maxChars: 4_000, since: currentTurnStart(messages) })
    expect(text).toContain("second attempt")
    expect(text).not.toContain("first attempt")
  })

  test("falls back to the whole transcript when no marker exists", () => {
    expect(currentTurnStart([reply("one"), reply("two")])).toBe(0)
  })
})

describe("hasParentReport: only the worker's own written text counts", () => {
  const toolOnly = { type: "assistant", content: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "bun test" }, content: [] } }] }
  const report = (text: string) => ({ type: "assistant", content: [{ type: "text", text }] })

  test("tool output alone is not a report — the evaluator must back off mid-work", () => {
    expect(hasParentReport([toolOnly])).toBe(false)
  })

  test("an assistant text reply is a report", () => {
    expect(hasParentReport([report("all tests pass")])).toBe(true)
  })

  test("only text inside the current turn counts", () => {
    const messages = [report("old turn"), { type: "user", text: "<goal>fix it</goal>" }, toolOnly]
    const since = currentTurnStart(messages)
    expect(since).toBe(2)
    expect(hasParentReport(messages, since)).toBe(false)
    expect(hasParentReport([...messages, report("done")], since)).toBe(true)
  })

  test("reasoning, injected user notes and empty text are not a report", () => {
    expect(hasParentReport([{ type: "assistant", content: [{ type: "reasoning", text: "thinking" }] }])).toBe(false)
    expect(hasParentReport([{ type: "user", text: "a report from a child" }])).toBe(false)
    expect(hasParentReport([report("  \n")])).toBe(false)
  })
})

describe("renderTranscript regression: a zero per-tool budget", () => {
  const toolHeavy = [
    { type: "user", text: "run the tests" },
    {
      type: "assistant",
      content: [
        { type: "tool", name: "shell", state: { status: "completed", input: { command: "bun test" }, content: [{ type: "text", text: `${"noise\n".repeat(2000)}12 pass 0 fail` }] } },
      ],
    },
  ]

  test("renders the cut marker with a bounded tail, never the whole tool output", () => {
    const text = renderTranscript(toolHeavy, { maxChars: 8_000, maxToolChars: 0 })
    expect(text).toContain("chars cut]")
    expect(text).not.toContain("12 pass 0 fail")
    expect(text.length).toBeLessThan(400)
  })
})

describe("revoked-proxy carriers read as absent instead of throwing", () => {
  const revokedArray = () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    return handle.proxy
  }
  const revokedObject = () => {
    const handle = Proxy.revocable({}, {})
    handle.revoke()
    return handle.proxy
  }
  const toolMessage = (state: Record<string, unknown>, name = "bash") => ({
    type: "assistant",
    content: [{ type: "tool", name, state }],
  })

  test("revoked message content is absent in the transcript, report, and summary narrows", () => {
    const message = { type: "assistant", content: revokedArray() }
    expect(renderTranscript([message], { maxChars: 8_000 })).toBe("")
    expect(hasParentReport([message])).toBe(false)
    expect(renderParentSummary([message], { maxChars: 4_000 })).toBe("")
  })

  test("revoked tool output content renders the tool with no output", () => {
    const text = renderTranscript(
      [toolMessage({ status: "completed", input: { command: "bun test" }, content: revokedArray() })],
      { maxChars: 8_000 },
    )
    expect(text).toContain("[tool bash] command: bun test")
  })

  test("a revoked state.input renders no args and is not an evaluator delegation", () => {
    // The input guards are record checks, not array checks: a revoked object must stop at the
    // guard, never reach the property reads behind it.
    const pending = renderTranscript([toolMessage({ status: "running", input: revokedObject() })], { maxChars: 8_000 })
    expect(pending).toContain("[tool bash running]")
    const summary = renderParentSummary(
      [toolMessage({ status: "completed", input: revokedObject(), content: [{ type: "text", text: "ran" }] }, "task")],
      { maxChars: 4_000 },
    )
    expect(summary).toContain("[tool task]")
    expect(summary).toContain("ran")
  })

  test("a revoked content on a subagent report is left in place, unthrown", () => {
    const content = revokedArray()
    const message = {
      type: "assistant",
      text: '<background-result kind="subagent" sessionID="ses_child">worker done</background-result>',
      content,
    }
    const [out] = withoutSubagentReports([message])
    expect((out as { text?: unknown }).text).toBe("")
    expect((out as { content?: unknown }).content).toBe(content)
  })
})

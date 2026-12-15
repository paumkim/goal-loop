import { describe, expect, test } from "bun:test"
import { diffUsage, elideAtWordBoundary, formatCost, formatDuration, formatDurationCoarse, formatSpend, formatStatus, formatTokens, outcomeStory, stripControls, stripLoneSurrogates, truncate, wrapLines } from "../../src/core/ui/format.ts"
import { safeCutIndex, safeStartIndex, safeTail } from "../../src/core/foundation/text-boundary.ts"
import stringWidth from "string-width"
import { EMPTY_USAGE, type GoalRecord } from "../../src/core/foundation/types.ts"

describe("format", () => {
  test("outcomeStory renders turns, elapsed and optional loop iterations", () => {
    expect(outcomeStory({ turns: 1, elapsedMs: 65_000 })).toBe("1 turn · 1m 05s")
    expect(outcomeStory({ turns: 12, elapsedMs: 3_725_000 })).toBe("12 turns · 1h 02m")
    expect(outcomeStory({ turns: 0, elapsedMs: 5_000 })).toBe("0 turns · 5s")
    expect(outcomeStory({ turns: 34, elapsedMs: 90_000, iterations: 4 })).toBe("34 turns · 1m 30s · 4 iterations")
    expect(outcomeStory({ turns: 3, elapsedMs: 1_000, iterations: 1 })).toBe("3 turns · 1s · 1 iteration")
    expect(outcomeStory({ turns: 3, elapsedMs: 1_000, iterations: 0 })).toBe("3 turns · 1s")
  })

  test("durations and tokens", () => {
    expect(formatDuration(5_000)).toBe("5s")
    expect(formatDuration(65_000)).toBe("1m 05s")
    expect(formatDuration(3_725_000)).toBe("1h 02m")
    expect(formatDurationCoarse(30_000)).toBe("<1m")
    expect(formatDurationCoarse(125 * 60_000)).toBe("2h05m")
    expect(formatTokens(950)).toBe("950")
    expect(formatTokens(12_345)).toBe("12k")
    expect(formatTokens(2_500_000)).toBe("2.50M")
    expect(formatTokens(999_499)).toBe("999k")
    expect(formatTokens(999_500)).toBe("1.00M")
    expect(formatTokens(999_999)).toBe("1.00M")
  })
  test("usage diff never goes negative", () => {
    expect(diffUsage(EMPTY_USAGE, { ...EMPTY_USAGE, cost: 5 }).cost).toBe(0)
  })
})

describe("diffUsage regression: non-finite host readings", () => {
  test("NaN and Infinity readings yield a zero delta, never NaN", () => {
    const d = diffUsage(
      { ...EMPTY_USAGE, cost: Number.NaN, input: Number.POSITIVE_INFINITY, output: Number.NEGATIVE_INFINITY, reasoning: Number.NaN, cacheRead: Number.POSITIVE_INFINITY, cacheWrite: Number.NaN },
      EMPTY_USAGE,
    )
    expect(d).toEqual(EMPTY_USAGE)
  })
  test("a non-finite baseline also yields a zero delta", () => {
    const d = diffUsage({ ...EMPTY_USAGE, cost: 5 }, { ...EMPTY_USAGE, cost: Number.NaN })
    expect(d.cost).toBe(0)
  })
  test("finite deltas are byte-identical to the old clamp", () => {
    expect(diffUsage(
      { ...EMPTY_USAGE, cost: 3.5, input: 100, output: 420, reasoning: 7, cacheRead: 9, cacheWrite: 11 },
      { ...EMPTY_USAGE, cost: 1.5, input: 250, output: 20, reasoning: 2, cacheRead: 4, cacheWrite: 6 },
    )).toEqual({ cost: 2, input: 0, output: 400, reasoning: 5, cacheRead: 5, cacheWrite: 5 })
  })
})

describe("truncate", () => {
  test("an ASCII string at exactly the cap is returned unchanged", () => {
    expect(truncate("a".repeat(42), 42)).toBe("a".repeat(42))
  })

  test("the cap is terminal cells, not code units — CJK text truncates at 2 cells per glyph", () => {
    const out = truncate("床前明月光疑是地上霜举头望明月低头思故乡", 12)
    // 5 CJK glyphs (10 cells) + … = 11 cells; a 6th glyph would overflow the 11-cell budget
    expect(stringWidth(out)).toBe(11)
    expect(out).toBe("床前明月光…")
  })

  test("the boundary never splits an astral emoji — no lone surrogate ever leaks", () => {
    const out = truncate("ship the 🚀 release notes now please", 13)
    // budget 12: "ship the 🚀" is exactly 11 cells, the dangling space is rstripped, + … = 12
    expect(stringWidth(out)).toBe(12)
    expect(out).toBe("ship the 🚀…")
    // a lone surrogate throws URIError here — the cheapest exact check
    expect(() => encodeURIComponent(out)).not.toThrow()
  })

  test("a ZWJ family emoji is one grapheme costing 2 cells", () => {
    const out = truncate("ab👨‍👩‍👧‍👦cd", 5)
    expect(stringWidth(out)).toBeLessThanOrEqual(5)
    expect(out).toBe("ab👨‍👩‍👧‍👦…")
  })

  test("a combining mark stays attached to its base — é never decomposes at the boundary", () => {
    const out = truncate("abe\u0301fghij", 4)
    expect(out).toBe("abe\u0301…")
    expect(stringWidth(out)).toBe(4)
  })

  test("max of 1 yields just the ellipsis; max of 0 yields empty", () => {
    expect(truncate("hello", 1)).toBe("…")
    expect(truncate("hello", 0)).toBe("")
    // an ellipsis wider than the cap itself degrades to whole graphemes of the ellipsis — never past max
    expect(truncate("hello", 2, "...")).toBe("..")
    expect(truncate("hello", 1, "...")).toBe(".")
    expect(stringWidth(truncate("hello", 2, "..."))).toBeLessThanOrEqual(2)
  })

  test("whitespace collapses before measuring", () => {
    expect(truncate("a   b\n\tc", 10)).toBe("a b c")
  })
})

describe("elideAtWordBoundary", () => {
  test("input at or under the budget is returned unchanged (identity, marker not added)", () => {
    const text = "v11: re-read the tree; fresh check green."
    expect(elideAtWordBoundary(text, text.length)).toBe(text)
    expect(elideAtWordBoundary(text, text.length + 10)).toBe(text)
    expect(elideAtWordBoundary("", 100)).toBe("")
  })

  test("an over-budget summary lands on a word boundary with the elision marker, never mid-word", () => {
    // The v12 regression shape: the summarizer's raw slice at 1600 chars ended mid-word at "bu…".
    const sentence = "the planner reasons over exactly this summary verbatim "
    const text = sentence.repeat(40) // 2240 chars, way over 1600
    const out = elideAtWordBoundary(text, 1600)
    expect(out.endsWith("…")).toBe(true)
    expect(out.length).toBeLessThanOrEqual(1600)
    // The last kept token is whole — the marker never glues onto a half-word.
    const kept = out.slice(0, -1)
    const lastToken = kept.split(" ").pop()!
    expect(text.startsWith(kept)).toBe(true)
    expect(sentence.includes(`${lastToken} `) || sentence.endsWith(lastToken)).toBe(true)
    // Nothing was added except the single marker unit at the end.
    expect(kept).toBe(text.slice(0, kept.length))
  })

  test("the boundary never splits a UTF-16 surrogate pair — no lone surrogate leaks", () => {
    // Emoji astral plane: "🚀" is two code units. Place it so it straddles the budget.
    const prefix = "x".repeat(1597)
    const text = `${prefix}🚀deploy the rocket` // 1597 + 2 + 17 = 1616 chars, over 1600
    const out = elideAtWordBoundary(text, 1600)
    expect(out.endsWith("…")).toBe(true)
    expect(out.length).toBeLessThanOrEqual(1600)
    expect(() => encodeURIComponent(out)).not.toThrow()
    expect(out.includes("�")).toBe(false)
  })

  test("a budget window with no whitespace cuts at the budget, backing off a high surrogate", () => {
    const text = `${"a".repeat(2005)}` // single 2005-char token
    const out = elideAtWordBoundary(text, 100)
    expect(out.endsWith("…")).toBe(true)
    expect(out).toBe(`${"a".repeat(99)}…`)
    const astral = `${"a".repeat(1599)}🚀xyz`
    const atAstral = elideAtWordBoundary(astral, 1601) // budget 1600 lands on the 🚀 high surrogate at 1599
    expect(atAstral.endsWith("…")).toBe(true)
    expect(() => encodeURIComponent(atAstral)).not.toThrow()
    expect(atAstral).toBe(`${"a".repeat(1599)}…`)
  })

  test("trailing whitespace before the marker is stripped; marker is the only added unit", () => {
    const text = `word one   ${"two ".repeat(600)}` // cut window falls inside a whitespace run
    const out = elideAtWordBoundary(text, 100)
    expect(out.endsWith("…")).toBe(true)
    expect(out.includes(" …")).toBe(false) // no dangling space before the marker
  })

  test("a zero or negative budget returns empty, never a bare marker", () => {
    expect(elideAtWordBoundary("hello world", 0)).toBe("")
    expect(elideAtWordBoundary("hello world", -5)).toBe("")
    expect(elideAtWordBoundary("hello world", 1)).toBe("…")
  })
})

describe("lone-surrogate sanitization in the text helpers", () => {
  test("stripLoneSurrogates drops unpaired halves, keeps valid pairs, and is an identity on clean text", () => {
    expect(stripLoneSurrogates("plain text 漢 😀")).toBe("plain text 漢 😀") // same reference value
    expect(stripLoneSurrogates("a\ud83db\ude00c😀d")).toBe("abc😀d")
    expect(stripLoneSurrogates("\ud83d\ude00")).toBe("😀")
    expect(stripLoneSurrogates("\ud83d")).toBe("")
  })

  test("truncate never renders wider than its cap on malformed input, and leaks no lone surrogate", () => {
    // The fuzz shape that failed before the sanitizer: a lone high surrogate beside combining marks made
    // the concatenated width (14) exceed the sum of per-grapheme widths used to fill the budget (13).
    const text = "😀 \ńx\n\ud83d 漢😀́漢é\ude00́é😀\na😀漢"
    const out = truncate(text, 13, "...")
    expect(stringWidth(out)).toBeLessThanOrEqual(13)
    expect(() => encodeURIComponent(out)).not.toThrow()
  })

  test("elideAtWordBoundary never emits a half surrogate from a malformed input", () => {
    const text = "漢漢漢\ud83déé\ude00\ud83da  \n"
    const out = elideAtWordBoundary(text, 6)
    expect(out.length).toBeLessThanOrEqual(6)
    expect(() => encodeURIComponent(out)).not.toThrow()
  })
})

describe("stripControls", () => {
  // The fast-path guard skips five regex passes only when no actionable byte is present. LF and tab
  // are deliberately *not* actionable — the chain preserves them — so ordinary multiline output must
  // take the fast path and come back byte-identical (same reference, no copy).
  test("is an identity on clean multiline text, including tabs and trailing newlines", () => {
    const clean = "347 pass\n\t298 skip\n0 fail\n"
    expect(stripControls(clean)).toBe(clean)
  })

  test("strips OSC/CSI/Fe, lone C0 and DEL, and normalizes CR", () => {
    expect(stripControls("a\u001b]0;title\u0007b")).toBe("ab")
    expect(stripControls("a\u001b]0;title\u001b\\b")).toBe("ab")
    expect(stripControls("a\u001b[31mb\u001b[0mc")).toBe("abc")
    expect(stripControls("a\u001bDb")).toBe("ab") // two-char Fe (ESC D)
    expect(stripControls("a\u0000\u0008\u000b\u000c\u000e\u001f\u007fb")).toBe("ab")
    expect(stripControls("a\r\nb\rc\nd")).toBe("a\nb\nc\nd")
    expect(stripControls("a\tb\nc")).toBe("a\tb\nc")
  })

  test("matches the full legacy chain on a deterministic fuzz corpus", () => {
    const legacy = (text: string): string =>
      text
        .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
        .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
        .replace(/\u001b[@-Z\\-_]/g, "")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
        .replace(/\r\n?/g, "\n")
    const pool = ["a", "\n", "\t", "\r", "\u001b[31m", "\u0000", "\u007f", " ", "\u001b]0;t\u0007"]
    let seed = 7
    const rand = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff)
    for (let k = 0; k < 256; k++) {
      let text = ""
      const len = rand() % 48
      for (let i = 0; i < len; i++) text += pool[rand() % pool.length]!
      expect(stripControls(text)).toBe(legacy(text))
    }
  })
})

describe("formatStatus", () => {
  const base = (): GoalRecord => ({
    version: 1,
    id: "goal_test",
    sessionID: "ses_test",
    directory: "/tmp/goal-test",
    condition: "all tests pass",
    status: "active",
    setAt: 1_000,
    startedAt: 1_000,
    turns: 3,
    stall: 0,
    retries: 0,
    checkins: 0,
    baseline: EMPTY_USAGE,
    history: [],
  })
  test("renders status, elapsed, turn count, spend and the evaluator reason", () => {
    const text = formatStatus({ ...base(), reason: "not met: no fresh gate output" }, 10_000, EMPTY_USAGE)
    expect(text).toContain("Goal active: all tests pass")
    expect(text).toContain("Running for 9s · 3 turns evaluated")
    expect(text).toContain("Spend:")
    expect(text).toContain("Evaluator: not met: no fresh gate output")
  })
  test("never renders loop lines", () => {
    const text = formatStatus(base(), 10_000, undefined)
    expect(text).not.toContain("Loop compact")
    expect(text).not.toContain("Loop:")
    expect(text).not.toContain("Iteration:")
  })
})

describe("wrapLines", () => {
  test("an empty string still paints one line", () => {
    expect(wrapLines("", 49)).toBe(1)
  })

  test("a string that fits the width — exactly or under — wraps to one line", () => {
    expect(wrapLines("a".repeat(49), 49)).toBe(1)
    expect(wrapLines("goal failed — /goal clear to reset", 49)).toBe(1)
    expect(wrapLines("paused · send a message to resume, or /goal clear", 49)).toBe(1)
  })

  test("wraps greedily at single spaces, never mid-word", () => {
    expect(wrapLines("judged impossible · rephrase the condition, else /goal clear", 49)).toBe(2)
    expect(wrapLines("turn cap reached · /goal clear or set a new goal — a message will not extend it", 49)).toBe(2)
    expect(wrapLines("5× not_met in a row · consider evaluator.verifyCommand", 49)).toBe(2)
  })

  test("a long failureLabel surfacing in the failed remediation costs the rows it actually needs", () => {
    // catalog remediation: `${label} — /goal clear to reset`; a 100-cell label needs three rows at 49 cells
    const text = `${"x".repeat(100)} — /goal clear to reset`
    expect(wrapLines(text, 49)).toBe(3)
  })

  test("a word longer than the line hard-breaks across as many rows as it needs", () => {
    expect(wrapLines("a".repeat(100), 49)).toBe(3)
    expect(wrapLines("short " + "b".repeat(100), 49)).toBe(4)
  })

  test("the width cap is terminal cells, not code units — CJK counts two", () => {
    // 30 CJK glyphs = 60 cells; at 49 cells per line that is two lines, never one
    expect(wrapLines("床".repeat(30), 49)).toBe(2)
  })

  test("an explicit newline forces a row even when the text would otherwise fit", () => {
    // The old split-on-space measured the whole string as one word and returned one row.
    expect(wrapLines("line one\nline two", 49)).toBe(2)
    expect(wrapLines("a\n\n\nb", 49)).toBe(4)
    expect(wrapLines("short\n" + "b".repeat(100), 49)).toBe(4) // second line hard-breaks into three rows
  })

  test("any whitespace run separates words, so tabs wrap like spaces", () => {
    expect(wrapLines("a\tb", 1)).toBe(2) // the tab separates two words that no longer fit on one cell
    expect(wrapLines("aa\tbb", 5)).toBe(1)
  })

  test("a non-finite width is clamped to the finite minimum instead of collapsing every comparison", () => {
    // NaN previously made `used + sep + w > max` always false, so any text returned one line.
    expect(wrapLines("a", NaN)).toBe(1)
    expect(wrapLines("abcd", NaN)).toBe(4)
    expect(wrapLines("ab cd", Infinity)).toBeGreaterThan(1)
  })
})

describe("formatSpend", () => {
  const spend = { ...EMPTY_USAGE, input: 1_480_000, output: 2_100, cacheRead: 739_000, cost: 0.9 }

  test("the full line renders tokens, cached volume and cost", () => {
    expect(formatSpend(spend)).toBe("2.22M in \u00B7 2.1k out \u00B7 739k cached \u00B7 $0.90")
  })

  test("the default unbounded-width fast path matches the general degradation loop", () => {
    const cases = [
      spend,
      { ...EMPTY_USAGE, input: 120_000, output: 8_400 },
      { ...EMPTY_USAGE, input: 1, output: 1, cacheRead: 1, cost: 0.001 },
      { ...EMPTY_USAGE, input: 999_999, output: 9_999, reasoning: 99, cacheWrite: 5, cost: 12.5 },
    ]
    for (const value of cases) {
      // A finite width larger than any rendered line can never trigger a drop, so the general loop and
      // the early return for the default Infinity must agree exactly.
      expect(formatSpend(value)).toBe(formatSpend(value, Number.MAX_SAFE_INTEGER))
    }
  })

  test("an absent cost renders tokens only — no fabricated $ figure", () => {
    const noCost = { ...EMPTY_USAGE, input: 120_000, output: 8_400 }
    expect(formatSpend(noCost)).toBe("120k in \u00B7 8.4k out")
  })

  test("a tight budget drops cached first, then out — the cost is the anchor", () => {
    // 36 cells is the clamp-floor card's spend budget (width 52 - left border 1 - padding 4 - LABEL 10 - gap 1)
    expect(formatSpend(spend, 36)).toBe("2.22M in \u00B7 2.1k out \u00B7 $0.90")
    // 28-cell budget forces out as well
    expect(formatSpend(spend, 28)).toBe("2.22M in \u00B7 2.1k out \u00B7 $0.90")
    expect(formatSpend(spend, 26)).toBe("2.22M in \u00B7 $0.90")
    // 16 cells keeps tokens + anchor exactly (16 cells, fits)
    expect(formatSpend(spend, 16)).toBe("2.22M in \u00B7 $0.90")
    expect(formatSpend(spend, 15)).toBe("$0.90")
  })

  test("the cost is never dropped and never clipped mid-figure — even at a budget smaller than the cost", () => {
    expect(formatSpend(spend, 5)).toBe("$0.90")
    expect(formatSpend(spend, 3)).toBe("$0.90")
    expect(formatSpend(spend, 0)).toBe("$0.90")
  })

  test("with a budget the degraded output never exceeds it while a figure remains to drop", () => {
    for (const budget of [26, 30, 37, 41, 56]) {
      expect(stringWidth(formatSpend(spend, budget))).toBeLessThanOrEqual(budget)
    }
  })
})

describe("formatDuration regression: non-finite input", () => {
  test("NaN and Infinity render 0s, never NaNs", () => {
    expect(formatDuration(Number.NaN)).toBe("0s")
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("0s")
    expect(formatDuration(Number.NEGATIVE_INFINITY)).toBe("0s")
  })
})

describe("formatDurationCoarse regression: non-finite input", () => {
  test("NaN and Infinity render <1m, never NaN/Infinity garbage", () => {
    expect(formatDurationCoarse(Number.NaN)).toBe("<1m")
    expect(formatDurationCoarse(Number.POSITIVE_INFINITY)).toBe("<1m")
    expect(formatDurationCoarse(Number.NEGATIVE_INFINITY)).toBe("<1m")
  })
})

describe("formatTokens/formatCost regression: non-finite input", () => {
  test("non-finite token and cost metrics render as zero, never NaNM/InfinityM", () => {
    expect(formatTokens(Number.NaN)).toBe("0")
    expect(formatTokens(Number.POSITIVE_INFINITY)).toBe("0")
    expect(formatTokens(Number.NEGATIVE_INFINITY)).toBe("0")
    expect(formatCost(Number.NaN)).toBe("$0")
    expect(formatCost(Number.POSITIVE_INFINITY)).toBe("$0")
    expect(formatCost(Number.NEGATIVE_INFINITY)).toBe("$0")
  })
  test("finite values are byte-identical to the pre-guard formatting", () => {
    expect(formatTokens(950)).toBe("950")
    expect(formatTokens(12_345)).toBe("12k")
    expect(formatTokens(2_500_000)).toBe("2.50M")
    expect(formatCost(0)).toBe("$0")
    expect(formatCost(-5)).toBe("$0")
    expect(formatCost(0.005)).toBe("<$0.01")
    expect(formatCost(0.5)).toBe("$0.50")
    expect(formatCost(12.345)).toBe("$12.35")
  })
})

// The code-unit caps elsewhere in src slice stored, judged and painted text; these helpers
// keep the cut on a clean UTF-16 boundary so no lone surrogate ever reaches that text.
describe("text boundary", () => {
  const pair = "\u{1F600}" // one astral character: high surrogate + low surrogate
  test("safeCutIndex never ends on a high surrogate", () => {
    const text = `ab${pair}cd`
    expect(safeCutIndex(text, 0)).toBe(0)
    expect(safeCutIndex(text, 2)).toBe(2)
    expect(safeCutIndex(text, 3)).toBe(2)
    expect(safeCutIndex(text, 4)).toBe(4)
    expect(safeCutIndex(text, text.length + 5)).toBe(text.length)
  })
  test("safeStartIndex never starts on a low surrogate", () => {
    const text = `ab${pair}cd`
    expect(safeStartIndex(text, 0)).toBe(0)
    expect(safeStartIndex(text, 2)).toBe(2)
    expect(safeStartIndex(text, 3)).toBe(4)
    expect(safeStartIndex(text, 4)).toBe(4)
    expect(safeStartIndex(text, text.length + 5)).toBe(text.length)
  })
  test("a malformed run of unpaired halves is trimmed whole, not one unit", () => {
    // Two consecutive highs: one backoff would still leave the slice ending on an orphan.
    expect(safeCutIndex("\uD800\uD800x", 2)).toBe(0)
    expect(safeCutIndex("\uD800\uD800x", 3)).toBe(3) // the 'x' after the run makes the end clean
    // Two consecutive lows: one advance would still leave the slice starting on an orphan.
    expect(safeStartIndex("\uDC00\uDC00x", 0)).toBe(2)
    expect(safeStartIndex("\uDC00\uDC00x", 1)).toBe(2)
  })
  test("safeTail keeps the cap without starting on a low surrogate", () => {
    const text = `ab${pair}cd`
    expect(safeTail(text, text.length)).toBe(text)
    expect(safeTail(text, 3)).toBe("cd")
    expect(safeTail(text, 4)).toBe(`${pair}cd`)
  })
  test("a corrupt budget stays bounded instead of propagating NaN", () => {
    expect(safeCutIndex("abc", Number.NaN)).toBe(0)
    expect(safeStartIndex("abc", Number.NaN)).toBe(3)
    expect(safeTail("abc", Number.NaN)).toBe("")
  })
})

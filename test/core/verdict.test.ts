import { describe, expect, test } from "bun:test"
import { isAlreadySatisfiedLanding, parseVerdict } from "../../src/core/judging/verdict.ts"

describe("parseVerdict", () => {
  test("strict JSON", () => {
    expect(parseVerdict('{"verdict":"met","reason":"tests pass"}')).toEqual({ verdict: "met", reason: "tests pass" })
  })
  test("fenced JSON with prose and thinking", () => {
    const text = '<think>hmm {not json}</think>Sure.\n```json\n{"verdict": "not_met", "reason": "lint fails"}\n```'
    expect(parseVerdict(text)).toEqual({ verdict: "not_met", reason: "lint fails" })
  })
  test("braces inside strings do not break extraction", () => {
    expect(parseVerdict('{"reason":"saw {x} in output","verdict":"impossible"}')?.verdict).toBe("impossible")
  })
  test("synonyms and line fallback", () => {
    expect(parseVerdict('{"verdict":"Not yet met","reason":""}')?.verdict).toBe("not_met")
    expect(parseVerdict('{"status":"achieved"}')?.verdict).toBe("met")
    expect(parseVerdict("VERDICT: impossible\nREASON: the API was removed")).toEqual({ verdict: "impossible", reason: "the API was removed" })
  })
  test("garbage yields undefined", () => {
    expect(parseVerdict("")).toBeUndefined()
    expect(parseVerdict("I think we are close")).toBeUndefined()
    expect(parseVerdict('{"verdict":"maybe"}')).toBeUndefined()
  })
  test("blocked/cannot are not_met, not impossible", () => {
    expect(parseVerdict('{"verdict":"blocked","reason":"waiting"}')?.verdict).toBe("not_met")
    expect(parseVerdict('{"verdict":"cannot","reason":"no api"}')?.verdict).toBe("not_met")
    expect(parseVerdict('{"verdict":"impossible"}')?.verdict).toBe("impossible")
    expect(parseVerdict('{"verdict":"infeasible"}')?.verdict).toBe("impossible")
  })
  test("long reasons are clamped", () => {
    expect(parseVerdict(JSON.stringify({ verdict: "met", reason: "a".repeat(5000) }))!.reason.length).toBeLessThanOrEqual(4000)
  })
  test("a clamped reason never splits a surrogate pair", () => {
    const reason = "a".repeat(3998) + "\u{1F600}" + "tail"
    const out = parseVerdict(JSON.stringify({ verdict: "met", reason }))
    expect(out!.reason.length).toBeLessThanOrEqual(4000)
    expect(out!.reason).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })
  test("forward-pointer gate: a met on the already-satisfied path without a next: line fails closed to not_met", () => {
    const out = parseVerdict('{"verdict":"met","reason":"Already satisfied at HEAD 3f3e1eb. No new work is produced by this iteration."}')
    expect(out?.verdict).toBe("not_met")
    expect(out?.reason).toContain("duplicate-without-forward-pointer")
    expect(out?.reason).toContain("Already satisfied at HEAD 3f3e1eb") // the original reason is quoted, fail closed
  })
  test("forward-pointer gate: the quoted original never splits a surrogate pair", () => {
    const head = "Already satisfied at HEAD 3f3e1eb. "
    const reason = head + "x".repeat(239 - head.length) + "\u{1F600}" + "tail"
    const out = parseVerdict(JSON.stringify({ verdict: "met", reason }))
    expect(out?.verdict).toBe("not_met")
    expect(out?.reason).toContain("…")
    expect(out?.reason).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  test("forward-pointer gate: a met on the already-satisfied path with a next: line naming a gap is accepted", () => {
    const out = parseVerdict('{"verdict":"met","reason":"Already satisfied at HEAD 3f3e1eb. No new work is produced by this iteration. next: docs/core.html stale cards"}')
    expect(out?.verdict).toBe("met")
    expect(out?.reason).toContain("next: docs/core.html stale cards")
  })
  test("isAlreadySatisfiedLanding mirrors the gate: only already-satisfied + next: qualifies", () => {
    expect(isAlreadySatisfiedLanding("Already satisfied at HEAD 3f3e1eb. next: docs/core.html stale cards")).toBe(true)
    expect(isAlreadySatisfiedLanding("No new work is produced by this iteration.\nnext: src/runtime/store.ts")).toBe(true)
    expect(isAlreadySatisfiedLanding("Already satisfied at HEAD 3f3e1eb. Nothing left to do.")).toBe(false)
    expect(isAlreadySatisfiedLanding("merged aa5e196: work landed; next: follow-up")).toBe(false) // genuinely new work
    expect(isAlreadySatisfiedLanding("all tests pass")).toBe(false)
  })
  test("forward-pointer gate: 'next: none', 'n/a' and an empty pointer name no concrete gap", () => {
    for (const reason of [
      "Already satisfied at HEAD 3f3e1eb. No new work is produced by this iteration. next: none",
      "Already satisfied at HEAD 3f3e1eb. next: n/a",
      "Already satisfied at HEAD 3f3e1eb. next:",
    ]) {
      expect(isAlreadySatisfiedLanding(reason)).toBe(false)
      const out = parseVerdict(JSON.stringify({ verdict: "met", reason }))
      expect(out?.verdict).toBe("not_met")
      expect(out?.reason).toContain("duplicate-without-forward-pointer")
    }
    // A concrete pointer still lands, including the rubric's multi-line numbered form.
    expect(isAlreadySatisfiedLanding("Already satisfied at HEAD 3f3e1eb. next:\n1. [high] add fuzz coverage")).toBe(true)
  })

  test("forward-pointer gate: 'no new work' and 'nothing to do' phrasing is gated the same", () => {
    expect(parseVerdict('{"verdict":"met","reason":"no new work was needed at this HEAD"}')?.verdict).toBe("not_met")
    expect(parseVerdict('{"verdict":"met","reason":"The work was already done. Nothing to do."}')?.verdict).toBe("not_met")
  })
  test("forward-pointer gate: a met for genuinely new work (no already-satisfied phrasing) is untouched", () => {
    expect(parseVerdict('{"verdict":"met","reason":"merged aa5e196: unified finish-time prune; 1693 tests green"}')?.verdict).toBe("met")
  })
  test("forward-pointer gate: the VERDICT-line fallback path is gated the same", () => {
    expect(parseVerdict("VERDICT: met\nREASON: Already satisfied at HEAD 3f3e1eb.")?.verdict).toBe("not_met")
    expect(parseVerdict("VERDICT: met\nREASON: Already satisfied at HEAD 3f3e1eb. next: src/runtime/store.ts")?.verdict).toBe("met")
  })
  test("forward-pointer gate: not_met and impossible are never gated", () => {
    expect(parseVerdict('{"verdict":"not_met","reason":"already satisfied but tempted"}')?.verdict).toBe("not_met")
    expect(parseVerdict('{"verdict":"impossible","reason":"already satisfied with something unavailable"}')?.verdict).toBe("impossible")
  })
  test("a verdict object with raw newlines in the reason parses (live evaluator output)", () => {
    const text = `{"verdict":"met","reason":"(a) Clause-by-clause judgment with evidence ref
clause=commit, status=satisfied
(b) Gaps: none material.
next: none"}`
    expect(parseVerdict(text)).toEqual({
      verdict: "met",
      reason: "(a) Clause-by-clause judgment with evidence ref\nclause=commit, status=satisfied\n(b) Gaps: none material.\nnext: none",
    })
  })
  test("the lenient pass keeps no regex state across calls (precompiled patterns)", () => {
    // Field patterns are precompiled with the `g` flag and reused. Each call must reset lastIndex:
    // without it, an early-returning parse leaves lastIndex past the real field of the next verdict,
    // so the next call silently loses its verdict. The two strings below exercise that exact sequence.
    const first = `{"verdict":"met","reason":"line one\nline two with a long reason string here"}`
    const second = `{"verdict":"not_met","reason":"second call with a different verdict"}`
    expect(parseVerdict(first)?.verdict).toBe("met")
    expect(parseVerdict(second)).toEqual({ verdict: "not_met", reason: "second call with a different verdict" })
    expect(parseVerdict(first)?.verdict).toBe("met")
    expect(parseVerdict(second)?.verdict).toBe("not_met")
  })
  test("a verdict object with an unescaped quote in the reason parses", () => {
    const text = `{"verdict":"not_met","reason":"(a) Tests failed
(b) Missing gate output for "bun run check"
next: run the gate"}`
    expect(parseVerdict(text)?.verdict).toBe("not_met")
    expect(parseVerdict(text)?.reason).toContain('"bun run check"')
    expect(parseVerdict(text)?.reason).toContain("next: run the gate")
  })
  test("a double-encoded verdict object parses", () => {
    const inner = JSON.stringify({ verdict: "met", reason: "merged abc1234: all gates green" })
    expect(parseVerdict(JSON.stringify(inner))).toEqual({ verdict: "met", reason: "merged abc1234: all gates green" })
  })
  test("a verdict object truncated mid-reason still yields its verdict token", () => {
    const text = '{"verdict":"met","reason":"(a) Clause-by-clause judgment with evidence ref'
    expect(parseVerdict(text)?.verdict).toBe("met")
    expect(parseVerdict(text)?.reason).toContain("Clause-by-clause judgment")
  })
  test("the lenient pass never manufactures a verdict from reason-only or unknown-token JSON", () => {
    expect(parseVerdict('{"reason":"(a) clause matrix"}')).toBeUndefined()
    expect(parseVerdict('{"verdict":"maybe","reason":"(a) unclear"}')).toBeUndefined()
    expect(parseVerdict('prose saying "verdict":"met" without an object')).toBeUndefined()
  })
  test("the lenient pass ignores a verdict-looking token quoted inside a reason string", () => {
    const text = '{"foo":1,"reason":"prior eval said "verdict":"met", but that was wrong\n and I disagree"}'
    expect(parseVerdict(text)).toBeUndefined()
    // A genuine top-level verdict key still wins even when the reason quotes another verdict token.
    expect(parseVerdict('{"verdict":"not_met","reason":"quoted "verdict":"met" in prose"}')?.verdict).toBe("not_met")
  })
  test("a verdict object quoted inside a malformed reason never overrides the outer verdict", () => {
    // jsonObjects used to restart its scan at every `{`, so the inner quoted object was parsed as a
    // top-level candidate by the strict pass before the lenient pass could see the real field.
    const notMet = '{"verdict":"not_met","reason":"prior eval returned\n{"verdict":"met"} but it was wrong"}'
    expect(parseVerdict(notMet)?.verdict).toBe("not_met")
    const met = '{"verdict":"met","reason":"prior eval returned\n{"verdict":"not_met"} but it was wrong"}'
    expect(parseVerdict(met)?.verdict).toBe("met")
  })
  test("the lenient pass finds the real verdict key after an embedded token in the reason", () => {
    // The old lenient pass used `.exec()` (first match only): the embedded token was rejected by the
    // object-key guard, then the loop moved to the next key instead of the next `"verdict"` occurrence.
    const text = '{"reason":"prior eval said "verdict":"met", but that was wrong\n and I disagree","verdict":"not_met"}'
    expect(parseVerdict(text)?.verdict).toBe("not_met")
  })

  test("an array candidate is not read as a record", () => {
    expect(parseVerdict('["met", "tests pass"]')).toBeUndefined()
  })
  test("structured reasons with clause matrix and next actions parse (compatibility)", () => {
    const met = parseVerdict(JSON.stringify({
      verdict: "met",
      reason: "(a) Clause 1: clause=commit landed, required=commit hash+branch, observed=abc1234 on wt/x merged to dev, status=satisfied, source/turn=turn 3.\\n(b) Gaps/flaws/risks: none material. What would falsify met? hidden regression in untested path. What important risk is untested? integration smoke.\\n(c) Repeated-failure/escalation: none.\\nnext: none",
    }))
    expect(met?.verdict).toBe("met")
    expect(met?.reason).toContain("clause=commit landed")
    expect(met?.reason).toContain("What would falsify met?")
    expect(met?.reason).toContain("next: none")

    const notMet = parseVerdict(JSON.stringify({
      verdict: "not_met",
      reason: "(a) Clause 1: clause=tests pass, required=bun run check output, observed=none, status=missing, source/turn=n/a.\\n(b) Gaps/flaws/risks: missing fresh gate evidence. What would falsify met? tests fail. What important risk is untested? build artifacts.\\n(c) Repeated-failure/escalation: none.\\nnext:\\n1. [high/risk] Run and show bun run check in worktree — gap/finding: no fresh gate output — proof: terminal output with exit 0.",
    }))
    expect(notMet?.verdict).toBe("not_met")
    expect(notMet?.reason).toContain("status=missing")
    expect(notMet?.reason).toContain("next:")
  })
})

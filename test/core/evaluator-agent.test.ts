import { describe, expect, test } from "bun:test"
import { checkin, continuation, directive, retry, systemReminder, DELEGATE_VERDICT } from "../../src/core/prompts.ts"
import { isEvaluatorReport, verdictFromNativeReport, echoedCondition, echoMatches } from "../../src/core/judging/evaluator-agent.ts"
import { renderTranscript } from "../../src/core/judging/transcript.ts"
import { COMMIT } from "./core-fixtures.ts"

describe("native evaluator verdict", () => {
  test("the system reminder states the do-work/evaluator contract once", () => {
    const text = systemReminder("c", COMMIT)
    expect((text.match(/evaluator/gi) ?? []).length).toBe(1)
    expect((text.match(/do the work/gi) ?? []).length).toBe(1)
    expect(text).toContain("Only command output and test results visible in this conversation count as evidence.")
    expect(text.split(DELEGATE_VERDICT).length - 1).toBe(1)
    expect(text.endsWith(DELEGATE_VERDICT)).toBe(true)
  })

  test("the kickoff directive tells the worker to report evidence and never judge the verdict", () => {
    const kickoff = directive("all tests pass", COMMIT)
    expect(kickoff).toContain(DELEGATE_VERDICT)
    expect(kickoff.endsWith(DELEGATE_VERDICT)).toBe(true) // last line, after the commit rule
    expect(kickoff).not.toContain("delegate the verdict to")
    expect(kickoff).not.toContain("task tool")
    expect(kickoff).not.toContain("Prove progress")
    expect(DELEGATE_VERDICT).toContain("don't judge the verdict, delegate that judgment, or narrate it")
    expect(DELEGATE_VERDICT).not.toContain("do not delegate, judge, or narrate")
    expect(DELEGATE_VERDICT).not.toContain("after your turn") // the conflicting evaluator-timing advice is gone
    expect(DELEGATE_VERDICT).toContain("Never state, declare, or assess whether the condition is met")
  })

  test("the verdict handoff makes delegated background subagents safe and drops timing advice (CCIX)", () => {
    // A parent must be able to end its turn while subagents run: goal-loop defers the verdict for active
    // sessions, and the harness injects the reports back to wake the parent. No "judges after your turn" worry.
    expect(DELEGATE_VERDICT).toContain("goal-loop detects active sessions and defers its verdict")
    expect(DELEGATE_VERDICT).toContain("no nudge")
    expect(DELEGATE_VERDICT).toContain("the harness injects results back to wake you")
    expect(DELEGATE_VERDICT).not.toContain("after your turn")
    for (const text of [
      directive("all tests pass", COMMIT),
      continuation({ condition: "a", turn: 2, reason: "not yet" }, COMMIT),
      checkin({ condition: "a", waitedMs: 1_000, subagents: 1, shells: 0 }, COMMIT),
      systemReminder("a", COMMIT),
    ]) {
      expect(text).toContain("the harness injects results back to wake you")
    }
  })

  test("every worker-facing prompt ends with the shared no-judge invariant (CXLII coverage hole)", () => {
    const prompts = [
      ["directive", directive("all tests pass", COMMIT)],
      ["continuation", continuation({ condition: "a", turn: 2, reason: "not yet" }, COMMIT)],
      ["retry", retry({ condition: "a", label: "timeout" }, COMMIT)],
      ["checkin", checkin({ condition: "a", waitedMs: 1_000, subagents: 1, shells: 0 }, COMMIT)],
      ["systemReminder", systemReminder("a", COMMIT)],
    ] as const
    for (const [name, text] of prompts) {
      expect({ name, endsWithInvariant: text.endsWith(DELEGATE_VERDICT) }).toEqual({ name, endsWithInvariant: true })
    }
    // The one source of truth replaced continuation's old, weaker custom wording.
    expect(continuation({ condition: "a", turn: 2, reason: "not yet" }, COMMIT)).not.toContain("The harness judges the condition after your turn")
  })

  test("only subagent reports from the evaluator agent count as verdicts", () => {
    expect(isEvaluatorReport({ source: "subagent", agent: "Evaluator", childID: "ses_1" })).toBe(true)
    expect(isEvaluatorReport({ source: "subagent", agent: "evaluator" })).toBe(true)
    expect(isEvaluatorReport({ source: "subagent", agent: "review" })).toBe(false)
    expect(isEvaluatorReport({ source: "shell", agent: "evaluator" })).toBe(false)
    expect(isEvaluatorReport(undefined)).toBe(false)
  })

  test("echoedCondition tolerates aliases and a strict-parse-failed body", () => {
    expect(echoedCondition('{"verdict":"met","condition":"Reply with DONE"}')).toBe("Reply with DONE")
    expect(echoedCondition('{"verdict":"met","echo":"Reply with DONE"}')).toBe("Reply with DONE")
    expect(echoedCondition('{"verdict":"met","reason":"bad \" quote","condition":"Reply with DONE"}')).toBe("Reply with DONE")
    expect(echoedCondition('{"verdict":"met","reason":"no echo"}')).toBeUndefined()
    // An explicitly present but empty echo is distinct from a missing field: the verdict gate uses the
    // empty string to fail closed on a harness-injected bare request, while a missing field stays tolerated.
    expect(echoedCondition('{"verdict":"met","condition":""}')).toBe("")
    expect(echoedCondition('{"verdict":"met","reason":"bad \\" quote","condition":""}')).toBe("")
  })

  test("echoMatches accepts exact, punctuated and paraphrased echoes but rejects a different goal", () => {
    // Re-pointed from the deleted conditionEchoMatches wrapper: compose the two underlying exports directly,
    // keeping the same assertions on the production token-overlap primitive.
    const expected = "Reply with the single word DONE."
    const matches = (body: string) => {
      const echo = echoedCondition(body)
      return echo === undefined ? false : echoMatches(echo, expected)
    }
    expect(matches('{"condition":"Reply with the single word DONE."}')).toBe(true)
    expect(matches('{"condition":"reply with the single word done"}')).toBe(true)
    expect(matches('{"condition":"Reply with the single word DONE. Extra."}')).toBe(true)
    expect(matches('{"condition":"Fix the roadmap-renderer.html layout"}')).toBe(false)
    expect(matches('{"condition":"Verify the anti-dup marker in the plugin"}')).toBe(false)
    expect(matches('{"verdict":"met","reason":"stale"}')).toBe(false)
  })

  test("the bounded echo-normalization memo keeps echoMatches exact cold and warm", () => {
    // Independent oracle: the same NFKC + Unicode-letter fold, reimplemented without the cache.
    const oracle = (text: string) => text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    const expected = "Reply with the single word DONE."
    const echoes = [
      "Reply with the single word DONE.", "reply with the single word done",
      "Reply with the single word DONE. Extra.", "Verify the anti-dup marker",
      "İstanbul — 魚🐟 release!", "  padded   reply  ",
    ]
    for (const echo of echoes) {
      const a = oracle(echo), b = oracle(expected)
      const want = a === b || a.includes(b) || b.includes(a)
      // Two passes: the second hits the memo for both the echo and the expected condition.
      for (let pass = 0; pass < 2; pass++) {
        expect(echoMatches(echo, expected)).toBe(want)
      }
    }
  })

  test("verdictFromNativeReport pins the exact stale-condition error text after the single-parse refactor", () => {
    const stale = { key: "stale", state: "completed", body: '{"verdict":"met","reason":"the 4-part prompt was implemented","condition":"Verify the anti-dup marker"}' }
    const expected = "Reply with the single word DONE."
    // The message is assembled from one parsed echo; quoting must stay byte-identical.
    expect(() => verdictFromNativeReport(stale, expected)).toThrow(
      'evaluator subagent judged a stale condition: expected "Reply with the single word DONE.", report echoed "Verify the anti-dup marker"',
    )
    // A JSON-ish body whose echo needed the alias fallback still parses once and produces the same text.
    const jsonish = { key: "jsonish", state: "completed", body: '{"verdict":"met","reason":"bad \" quote","condition":"Verify the anti-dup marker"}' }
    expect(() => verdictFromNativeReport(jsonish, expected)).toThrow(/report echoed "Verify the anti-dup marker"/)
    // No expected condition: the echo is never parsed and behavior is unchanged.
    expect(verdictFromNativeReport(stale)).toEqual({ verdict: "met", reason: "the 4-part prompt was implemented" })
  })

  test("verdictFromNativeReport rejects a verdict that echoes a stale condition", () => {
    const stale = { key: "x", state: "completed", body: '{"verdict":"met","reason":"the 4-part prompt was implemented","condition":"Verify the anti-dup marker"}' }
    expect(() => verdictFromNativeReport(stale, "Reply with the single word DONE.")).toThrow(/judged a stale condition/)
    const matching = { key: "y", state: "completed", body: '{"verdict":"met","reason":"ok","condition":"Reply with the single word DONE."}' }
    expect(verdictFromNativeReport(matching, "Reply with the single word DONE.")).toEqual({ verdict: "met", reason: "ok" })
    // No expected condition pins the legacy call sites: behavior is unchanged without one.
    expect(verdictFromNativeReport(stale)).toEqual({ verdict: "met", reason: "the 4-part prompt was implemented" })
    // A judge that omits the echo (small models follow the worker's shorter contract) is still accepted — rejecting
    // every echo-less verdict stalled the loop on not_met for every turn.
    const noEcho = { key: "z", state: "completed", body: '{"verdict":"met","reason":"the reply was DONE"}' }
    expect(verdictFromNativeReport(noEcho, "Reply with the single word DONE.")).toEqual({ verdict: "met", reason: "the reply was DONE" })
    // An explicit empty echo (a harness-injected bare request) is not the same as an omitted field: it cannot
    // name the armed condition, so it fails closed instead of scoring as this turn's verdict.
    const emptyEcho = { key: "e", state: "completed", body: '{"verdict":"met","reason":"no evidence","condition":""}' }
    expect(() => verdictFromNativeReport(emptyEcho, "Reply with the single word DONE.")).toThrow(/judged a stale condition/)
  })

  test("a stale-condition preview never splits a surrogate pair", () => {
    const expected = "x".repeat(159) + "\u{1F600}tail"
    const echoed = "y".repeat(159) + "\u{1F600}tail"
    const stale = { key: "s", state: "completed", body: JSON.stringify({ verdict: "met", reason: "ok", condition: echoed }) }
    let message = ""
    try { verdictFromNativeReport(stale, expected) } catch (e) { message = (e as Error).message }
    expect(message).toContain("judged a stale condition")
    expect(message).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  test("every fail-closed verdict error clips the raw body at one shared 500-char preview", () => {
    // The four error paths used to repeat a literal `slice(0, 500)`; pin that they all still clip at
    // the same width so moving to one helper changed no message.
    const long = "A".repeat(700)
    const first500 = "A".repeat(500)
    const errorFor = (state: string, body: string) => {
      try { verdictFromNativeReport({ key: "x", body, state }); return "" } catch (e) { return (e as Error).message }
    }
    expect(errorFor("error", long)).toBe(`evaluator subagent failed: ${first500}`)
    expect(errorFor("completed", `"rests_on":{} ${long}`)).toBe(
      `evaluator subagent returned a verdict from a different evaluation contract: ${`"rests_on":{} ${long}`.slice(0, 500)}`,
    )
    expect(errorFor("completed", long)).toBe(
      `unreadable verdict: evaluator subagent returned no authoritative verdict/met field (status/result are not verdicts): ${first500}`,
    )
  })

  test("a failed or unreadable native report throws so the generation judge can take over", () => {
    expect(() => verdictFromNativeReport({ key: "x", body: "Free usage limit reached (429)", state: "error" })).toThrow(/evaluator subagent failed: Free usage limit reached/)
    expect(() => verdictFromNativeReport({ key: "x", body: "no verdict here", state: "completed" })).toThrow(/unreadable verdict/)
    expect(verdictFromNativeReport({ key: "x", body: '{"verdict":"met","reason":"ok"}', state: "completed" })).toEqual({ verdict: "met", reason: "ok" })
  })

  test("a replayed verdict from a foreign rubric is rejected instead of scoring a false met", () => {
    // Exact body shape from the live ses_dffcbe0b / replay:hello. failure: an i18n/Astro review rubric with
    // `status` instead of `verdict` and no condition echo. parseVerdict would otherwise read status:met as met.
    const replay = [
      '{"rests_on":"Set of four runtime code files across i18n, landing page, pricing, and presale page",',
      '"status":"met","target_files":[{"path":"src/i18n/locales/en.json","status":"edited"}],',
      '"observed_evidence":"en.json has landingFeature keys","verified_this_turn":"empty diff"}',
    ].join("")
    expect(() => verdictFromNativeReport({ key: "replay", body: replay, state: "completed" }, "replay: hello.")).toThrow(/different evaluation contract/)
    // Even without the foreign marker keys, a bare status/result field is not an authoritative verdict.
    expect(() => verdictFromNativeReport({ key: "status", body: '{"status":"met","reason":"done"}', state: "completed" })).toThrow(/unreadable verdict.*no authoritative verdict\/met field/)
    expect(() => verdictFromNativeReport({ key: "result", body: '{"result":"met","reason":"done"}', state: "completed" })).toThrow(/unreadable verdict.*no authoritative verdict\/met field/)
    // A real met, including the small-model `{met, reason}` shape with no echo, is still accepted.
    expect(verdictFromNativeReport({ key: "ok", body: '{"met":true,"reason":"done"}', state: "completed" }, "replay: hello.")).toEqual({ verdict: "met", reason: "done" })
  })

  test("a tool call digest shows a readable command, not the raw input JSON", () => {
    const text = renderTranscript([
      {
        type: "assistant",
        content: [{
          type: "tool",
          name: "bash",
          state: { status: "completed", input: { command: "bun test src/core/judging/transcript.ts" }, content: [{ type: "text", text: "12 pass 0 fail" }] },
        }],
      },
    ], { maxChars: 4_000 })
    expect(text).toContain("command: bun test src/core/judging/transcript.ts")
    expect(text).not.toContain('{"command"')
    expect(text).toContain("output:")
    expect(text).toContain("12 pass 0 fail")
  })
})

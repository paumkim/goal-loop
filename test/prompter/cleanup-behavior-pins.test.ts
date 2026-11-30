/**
 * Behavior pins from the regression audit of the cleanup diff. The cleanup shared several helpers:
 * instruction-tag grammar, free-usage quota regexes, bounded memo limits, formatting, find segments,
 * dossier naming and config merging. These cases were run against both revisions (37 differential
 * cases, 0 mismatches); this file keeps a compact set of the observable outputs in the gate so a
 * later edit to a shared helper cannot silently change them again.
 */
import { describe, expect, test } from "bun:test"
import { currentTurnStart } from "../../src/core/judging/transcript.ts"
import { isUsageLimitError } from "../../src/core/errors/index.ts"
import { cellWidth, formatDuration, formatTokens, normalizeConditionText, stripControls } from "../../src/core/ui/format.ts"
import { findMatches, matchLabel, segmentLine } from "../../src/core/ui/find.ts"
import { artifactName, inlineCode, shortSha } from "../../src/core/evidence/dossier.ts"
import { stripReasoningControl } from "../../src/core/ui/sanitize.ts"
import { mergeConfig } from "../../src/prompter/config.ts"
import { DEFAULT_CONFIG } from "../../src/prompter/defaults.ts"

describe("cleanup behavior pins (audited against the pre-cleanup revision)", () => {
  test("goal-instruction tags keep the original word-boundary grammar", () => {
    expect(currentTurnStart([{ type: "user", text: "<goal>do it" }])).toBe(1)
    expect(currentTurnStart([{ type: "user", text: "<goal-loop ping" }])).toBe(1)
    expect(currentTurnStart([{ type: "user", text: "<goal-note>hi" }])).toBe(1)
    expect(currentTurnStart([{ type: "user", text: "plain" }])).toBe(0)
  })

  test("composed free-usage quota regexes still classify codes and reject negated prose", () => {
    expect(isUsageLimitError({ code: "free_usage_limit" })).toBe(true)
    expect(isUsageLimitError({ code: "freeusagelimiterror" })).toBe(true)
    expect(isUsageLimitError({ code: "", message: "no usage limit was configured" })).toBe(false)
  })

  test("bounded text helpers keep their outputs", () => {
    expect(normalizeConditionText("  Hello   WORLD  ")).toBe("hello world")
    expect(cellWidth("a\u001b[31mb")).toBe(2)
    expect(stripControls("a\u0001b")).toBe("ab")
    expect(formatDuration(65_000)).toBe("1m 05s")
    expect(formatTokens(1234)).toBe("1.2k")
  })

  test("find segments and labels keep their boundaries", () => {
    expect(findMatches(["alpha", "Beta", "ALPHA"], "alp")).toEqual([true, false, true])
    expect(segmentLine("the alpha beta", "alp")).toEqual([
      { text: "the ", match: false },
      { text: "alp", match: true },
      { text: "ha beta", match: false },
    ])
    expect(matchLabel(2)).toBe("2 matches")
  })

  test("dossier naming and quoting keep their shapes", () => {
    expect(artifactName("stem", 1_800_000_000_000, 2)).toBe("goal-stem-20270115-080000-3.md")
    expect(shortSha("abcdef1234567890")).toBe("abcdef1")
    expect(inlineCode("a `tick` and ``double``")).toBe("``` a `tick` and ``double`` ```")
  })

  test("reasoning-control stripping and config merging stay unchanged", () => {
    expect(stripReasoningControl("a\u200bb")).toBe("a\u200bb")
    expect(mergeConfig(DEFAULT_CONFIG, { maxTasksPerTick: 5, maxSpendUsd: 2 }).maxTasksPerTick).toBe(5)
  })
})

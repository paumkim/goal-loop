import { describe, expect, test } from "bun:test"
import type { GoalSnapshot, UsageSnapshot } from "../../src/core/foundation/types.ts"
import { buildLoopDossier, fenceBlock, fileStampOf, inlineCode, isoOf, quote, recordStatusCell, shortSha, stampOf, GAP } from "../../src/core/evidence/dossier.ts"
import { dossierExportName } from "../../src/core/evidence/dossier-export.ts"
import { dossierIndexName } from "../../src/core/evidence/dossier-index.ts"
import { reviewName } from "../../src/core/evidence/dossier-review.ts"
import { sealedDossierName } from "../../src/core/evidence/dossier-seal.ts"

describe("recordStatusCell", () => {
  test("matches every former per-domain mapping, including unknown and stray statuses", () => {
    const old = {
      verify: (v: string) => (v === "present" ? "yes" : v === "missing" ? "no" : "unknown"),
      reach: (v: string) => (v === "ancestor" ? "yes" : v === "unreached" ? "no" : "unknown"),
      sign: (v: string) => (v === "verified" ? "yes" : v === "unverified" ? "no" : "unknown"),
    }
    const domains = [
      ["present", "missing", old.verify],
      ["ancestor", "unreached", old.reach],
      ["verified", "unverified", old.sign],
    ] as const
    const statuses = ["present", "missing", "ancestor", "unreached", "verified", "unverified", "unknown", "", "stray"]
    for (const [positive, negative, oracle] of domains) {
      for (const status of statuses) expect(recordStatusCell(status, positive, negative)).toBe(oracle(status))
    }
  })
})

const now = 1_800_000_000_000
const zero: UsageSnapshot = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const spend = (cost: number): UsageSnapshot => ({ ...zero, cost, input: 12_000, output: 3_000 })

const dossierGoal = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal-dossier",
  sessionID: "ses_secret_session_id",
  directory: "/tmp/dossier",
  condition: "make every iteration visible at a glance",
  status: "active",
  reason: "not met: the trail still hides turn 2",
  setAt: now - 1000 * 60 * 90,
  startedAt: now - 1000 * 60 * 90,
  turns: 2,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: zero,
  history: [
    { turn: 1, verdict: "not_met", reason: "trail done, snapshots missing", at: now - 1000 * 60 * 60, toolCalls: 9, spend: spend(0.21), sha: "abc1234def5678" },
    { turn: 2, verdict: "met", reason: "all snapshots green", at: now - 1000 * 60 * 5, toolCalls: 4, spend: spend(0.13), sha: "def9876abc4321" },
  ],
  elapsedMs: 1000 * 60 * 90,
  evaluating: false,
  waiting: false,
  spend: spend(2.14),
  contextSize: 88_000,
  ...overrides,
})

describe("buildLoopDossier", () => {
  test("renders the goal dossier spine: condition, status, verdict trail, verify gate", () => {
    const doc = buildLoopDossier(dossierGoal(), now)
    expect(doc).toContain("# Goal dossier")
    expect(doc).toContain("make every iteration visible at a glance")
    expect(doc).toContain("- Status: active")
    expect(doc).toContain("Elapsed:")
    expect(doc).toContain("## Verdict trail (2 evaluated turns)")
    expect(doc).toContain("| 1 | not_met | 9 | abc1234 | $0.21 | — |")
    expect(doc).toContain("Tallies: met 1 · not_met 1 · impossible 0")
    expect(doc).toContain("## Verify gate")
    expect(doc).not.toContain("## Completed iterations")
  })

  test("is deterministic — identical input renders a byte-identical document", () => {
    const first = buildLoopDossier(dossierGoal(), now)
    const second = buildLoopDossier(dossierGoal(), now)
    expect(second).toBe(first)
    // Determinism must not mean "deterministically wrong": pin the document itself so a regression
    // that drops a section, a row or a tally fails this test even though both calls still agree.
    expect(first).toContain("# Goal dossier")
    expect(first).toContain("## Verdict trail (2 evaluated turns)")
    expect(first).toContain("## Verify gate")
    expect(first).toContain("| 1 | not_met | 9 | abc1234 | $0.21 | — |")
    expect(first).toContain("Tallies: met 1 · not_met 1 · impossible 0")
  })

  test("omits the session id from the document", () => {
    const doc = buildLoopDossier(dossierGoal(), now)
    expect(doc).not.toContain("ses_secret_session_id")
  })

  test("verdict turns with no measurements render gaps, never fabricated figures", () => {
    const unmeasured = dossierGoal({
      history: [{ turn: 1, verdict: "met", reason: "done", at: now - 1000 }],
      spend: undefined,
    })
    const doc = buildLoopDossier(unmeasured, now)
    expect(doc).toContain("| 1 | met | — | — | — | — |")
    expect(doc).not.toContain("$0.00")
    expect(doc).toContain("No verify gate result on this record")
  })

  test("a record with an empty verdict trail renders honestly", () => {
    const empty = dossierGoal({ history: [] })
    const doc = buildLoopDossier(empty, now)
    expect(doc).toContain("# Goal dossier")
    expect(doc).toContain("## Verdict trail (0 evaluated turns)")
    expect(doc).toContain("No turns have been evaluated yet.")
    expect(doc).not.toContain("## Completed iterations")
  })

  test("free text is quoted — a condition with # and backticks forges no structure", () => {
    const hostile = dossierGoal({ condition: "ship it\n## Forged heading\n```\nrm -rf /\n```" })
    const doc = buildLoopDossier(hostile, now)
    expect(doc).not.toContain("\n## Forged heading")
    expect(doc).toContain("> ## Forged heading")
  })

  test("verify gate: fenced tail, honest result line, and absent-gate wording", () => {
    const withVerify = dossierGoal({
      lastVerify: { command: "bun run check", code: 0, at: now - 1000, tail: "spec-check: ok (45 files, 973 tests)\n```\nnot a fence break" },
    })
    const doc = buildLoopDossier(withVerify, now)
    expect(doc).toContain("- Command: `bun run check`")
    expect(doc).toContain("- Result: exit 0")
    expect(doc).toContain("````") // fence outgrew the ``` run inside the tail
    const without = buildLoopDossier(dossierGoal({ lastVerify: undefined }), now)
    expect(without).toContain("No verify gate result on this record")
  })

  test("zero-tool met verdicts are counted as satisfied-at-HEAD", () => {
    const satisfied = dossierGoal({
      history: [{ turn: 1, verdict: "met", reason: "already there", at: now - 1000, toolCalls: 0 }],
    })
    expect(buildLoopDossier(satisfied, now)).toContain("1 met with zero tool calls (condition already held at HEAD)")
  })

  test("helper edges: isoOf, shortSha, fences", () => {
    expect(isoOf(Number.NaN)).toBe(GAP)
    expect(isoOf(now)).toBe(new Date(now).toISOString())
    expect(shortSha(undefined)).toBe(GAP)
    expect(shortSha("abc1234def")).toBe("abc1234")
    expect(shortSha("abc")).toBe("abc")
    // non-hex labels print whole even when longer than seven cells — never cut mid-name
    expect(shortSha("not-a-hex-sha-identifier-abcdef")).toBe("not-a-hex-sha-identifier-abcdef")
    expect(shortSha("legacy-label")).toBe("legacy-label")
    // hex abbreviations still hold, including uppercase shas
    expect(shortSha("ABC1234DEF")).toBe("ABC1234")
    expect(shortSha("abcdef1234567890abcdef1234567890abcdef12")).toBe("abcdef1")
    expect(inlineCode("plain")).toBe("`plain`")
    expect(inlineCode("a`b")).toBe("`` a`b ``")
    expect(fenceBlock("plain")[0]).toBe("```")
    expect(fenceBlock("has `` inside")[0]).toBe("```")
    expect(fenceBlock("has ``` inside")[0]).toBe("````")
    expect(quote("a\n\nb")).toEqual(["> a", ">", "> b"])
  })
})

describe("stampOf regression: unrepresentable clocks", () => {
  test("stamps the epoch instead of throwing on RangeError", () => {
    expect(stampOf(1e20)).toBe("1970-01-01T00:00:00.000Z")
    expect(stampOf(Number.POSITIVE_INFINITY)).toBe("1970-01-01T00:00:00.000Z")
    expect(stampOf(Number.NaN)).toBe("1970-01-01T00:00:00.000Z")
    expect(stampOf(0)).toBe("1970-01-01T00:00:00.000Z")
    expect(stampOf(1_800_000_000_000)).toBe(new Date(1_800_000_000_000).toISOString())
  })
})

describe("fileStampOf: one shared stamp for every dossier exporter", () => {
  // The pre-unification algorithm, kept here verbatim as the equivalence oracle.
  const oldStamp = (ms: number): string => {
    const pad = (n: number): string => String(n).padStart(2, "0")
    const date = new Date(Number.isFinite(ms) ? ms : 0)
    const valid = Number.isFinite(date.getTime()) ? date : new Date(0)
    return (
      `${valid.getUTCFullYear()}${pad(valid.getUTCMonth() + 1)}${pad(valid.getUTCDate())}` +
      `-${pad(valid.getUTCHours())}${pad(valid.getUTCMinutes())}${pad(valid.getUTCSeconds())}`
    )
  }
  const clocks = [
    0,
    now,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    8.64e15 + 1,
    -8.64e15 - 1,
    Date.UTC(9999, 11, 31, 23, 59, 59),
    Date.UTC(2000, 0, 1, 0, 0, 0),
  ]

  test("matches the historical per-exporter stamp for finite, NaN, infinite and out-of-range clocks", () => {
    for (const clock of clocks) expect(fileStampOf(clock)).toBe(oldStamp(clock))
  })

  test("every exporter name embeds the same shared stamp and retry suffix", () => {
    for (const clock of clocks) {
      const stamp = fileStampOf(clock)
      expect(dossierExportName(clock, 2)).toBe(`goal-dossier-${stamp}-3.md`)
      expect(dossierIndexName(clock, 2)).toBe(`goal-dossier-index-${stamp}-3.md`)
      expect(reviewName(clock, 2)).toBe(`goal-dossier-review-${stamp}-3.md`)
      expect(sealedDossierName(clock, 2)).toBe(`goal-dossier-sealed-${stamp}-3.md`)
    }
  })
})

import { describe, expect, test } from "bun:test"
import type { GoalSnapshot, UsageSnapshot, VerifyCheckEvidence } from "../../src/core/foundation/types.ts"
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

describe("verification variants in the dossier", () => {
  const matrixCheck = (overrides: Partial<VerifyCheckEvidence> = {}): VerifyCheckEvidence => ({
    id: "unit",
    type: "tests",
    command: "bun test",
    required: true,
    scoped: true,
    pass: true,
    code: 0,
    ...overrides,
  })

  test("the verdict trail's verify cell names timeout and error instead of a fake exit code", () => {
    const doc = buildLoopDossier(dossierGoal({
      history: [
        { turn: 1, verdict: "not_met", reason: "timed out", at: now, verify: { command: "bun run check", code: null, timedOut: true } },
        { turn: 2, verdict: "not_met", reason: "spawn failed", at: now, verify: { command: "bun run check", code: null } },
        { turn: 3, verdict: "not_met", reason: "red", at: now, verify: { command: "bun run check", code: 3 } },
      ],
    }), now)
    expect(doc).toContain("| 1 | not_met | — | — | — | timeout |")
    expect(doc).toContain("| 2 | not_met | — | — | — | error |")
    expect(doc).toContain("| 3 | not_met | — | — | — | exit 3 |")
  })

  test("the verdict prose summarizes the matrix (profile, required count, timing) and falls back to the verify line", () => {
    const doc = buildLoopDossier(dossierGoal({
      history: [
        {
          turn: 1,
          verdict: "met",
          reason: "matrix",
          at: now,
          verification: {
            profile: "broad",
            broadGoal: true,
            pass: true,
            missing: [],
            timing: { totalMs: 1234, concurrency: 3, parallel: true, reused: 2, executed: 4, skipped: 0 },
            checks: [matrixCheck(), matrixCheck({ id: "lint", type: "lint", required: false })],
          },
        },
        { turn: 2, verdict: "not_met", reason: "legacy verify", at: now, verify: { command: "bun run check", code: null, timedOut: true, tail: "killed after 600s" } },
      ],
    }), now)
    expect(doc).toContain("- turn 1 · met ·")
    expect(doc).toContain("matrix broad/broad pass (1 required, 1234ms parallel x3 reused 2)")
    expect(doc).toContain("verify timeout `bun run check`")
    expect(doc).toContain("> verify output tail:")
    expect(doc).toContain("> killed after 600s")
  })

  test("the verify gate renders the full matrix: result, timing, coverage, per-check detail and tails", () => {
    const doc = buildLoopDossier(dossierGoal({
      lastVerification: {
        profile: "broad",
        broadGoal: true,
        pass: false,
        at: now,
        missing: ["lint", "slow"],
        coverageReasons: ["goal scope is broader than the configured profile"],
        timing: { totalMs: 4321, concurrency: 2, parallel: true, reused: 1, executed: 3, skipped: 1 },
        malformedGoalChecks: [{ raw: "verify: run it", reason: "unknown check type" }],
        checks: [
          matrixCheck({
            artifactPatterns: ["reports/*.json"],
            artifactMatched: ["reports/unit.json"],
            artifactMissing: ["reports/lint.json"],
            scopeDecision: "scoped for broad profile",
            tail: "1 failing\n```\nforged fence",
            durationMs: 120,
            parallel: true,
            concurrency: 2,
            label: "unit suite",
            source: "goal-declared",
            executionMode: "artifact",
          }),
          matrixCheck({ id: "lint", type: "lint", pass: false, code: 1, scoped: false, reason: "unscoped for this goal", nextAction: "scope lint to src/" }),
          matrixCheck({ id: "smoke", type: "smoke", required: false, skipped: true, pass: false, code: null }),
          matrixCheck({ id: "slow", type: "custom", timedOut: true, pass: false, code: null }),
        ],
      },
    }), now)
    expect(doc).toContain("- Matrix profile: broad (broad goal)")
    expect(doc).toContain("- Result: fail · 1/3 required checks satisfied")
    expect(doc).toContain("- Timing: total 4321ms, concurrency 2, executed 3, reused 1, skipped 1, parallel true")
    expect(doc).toContain("- Coverage reasons: goal scope is broader than the configured profile")
    expect(doc).toContain("- Missing/unscoped/failed required checks: lint, slow")
    expect(doc).toContain("- Malformed goal-declared directives ignored (never executed): verify: run it (unknown check type)")
    expect(doc).toContain("  - unit · tests · required · source=goal-declared · mode=artifact · pass · label=unit suite · parallel@2 · 120ms cmd=`bun test`")
    expect(doc).toContain("    - scope decision: scoped for broad profile")
    expect(doc).toContain("    - artifact patterns: reports/*.json")
    expect(doc).toContain("    - artifact matched: reports/unit.json")
    expect(doc).toContain("    - artifact missing: reports/lint.json")
    expect(doc).toContain("    - evidence/output tail:")
    expect(doc).toContain("      ````") // fence outgrew the ``` run inside the tail
    expect(doc).toContain("  - lint · lint · required · source=configured · mode=command · unscoped cmd=`bun test`")
    expect(doc).toContain("    - reason: unscoped for this goal")
    expect(doc).toContain("    - next action: scope lint to src/")
    expect(doc).toContain("  - smoke · smoke · optional · source=configured · mode=command · skipped cmd=`bun test`")
    expect(doc).toContain("  - slow · custom · required · source=configured · mode=command · timeout cmd=`bun test`")
  })

  test("a passing matrix check carries no next action", () => {
    const doc = buildLoopDossier(dossierGoal({
      lastVerification: { profile: "default", broadGoal: false, pass: true, at: now, missing: [], checks: [matrixCheck({ nextAction: "not shown when green" })] },
    }), now)
    expect(doc).toContain("- Result: pass · 1/1 required checks satisfied")
    expect(doc).not.toContain("next action: not shown when green")
  })

  test("a verify gate with no output says so instead of rendering an empty fence", () => {
    const doc = buildLoopDossier(dossierGoal({ lastVerify: { command: "bun run check", code: 0, at: now } }), now)
    expect(doc).toContain("- Output tail: (none — the command produced no output)")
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
describe("retired shared record helpers", () => {
  test("iterationList is not exported", async () => {
    // The five record tables that shared it now format their own column; a leftover export
    // would invite a sixth reader of a helper nobody owns.
    const dossier = await import("../../src/core/evidence/dossier.ts")
    expect("iterationList" in dossier).toBe(false)
  })
})

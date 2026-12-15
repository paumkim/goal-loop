import { describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import { parseLearningEntries, serializeLearningEntry, type LearningEntry } from "../../src/core/telemetry/learning-log.ts"
import {
  DEFAULT_TELEMETRY_MAX_CHARS,
  PROMPT_LEARNINGS_MAX_CHARS,
  RECURRING_THEME_THRESHOLD,
  formatLearningsForPrompt,
  formatOutcomeTelemetry,
  normalizeReason,
  normalizeReasonMemo,
  summarizeOutcomeTelemetry,
} from "../../src/core/telemetry/outcome-telemetry.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import type { BackgroundWork, Clock, EvaluationResult, StoragePort } from "../../src/runtime/ports.ts"
import { GoalStore } from "../../src/runtime/store.ts"
import type { GoalStatus, UsageSnapshot } from "../../src/core/foundation/types.ts"

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

const dirs: string[] = []
const track = async () => {
  const dir = await mkdtemp(join(tmpdir(), "goal-telemetry-"))
  dirs.push(dir)
  return dir
}
const cleanup = async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
}

class FakeClock implements Clock {
  t = 1_700_000_000_000
  now = () => this.t
  setTimeout = (fn: () => void, _ms: number) => (setTimeout(fn, 0) as unknown as number)
  clearTimeout = (id: unknown) => clearTimeout(id as number)
}

class MemoryStorage implements StoragePort {
  data = new Map<string, unknown>()
  get = async (key: string) => structuredClone(this.data.get(key))
  set = async (key: string, value: unknown) => void this.data.set(key, structuredClone(value))
  remove = async (key: string) => void this.data.delete(key)
  scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
  })
}

const silentLog = { info() {}, warn() {}, error() {} }

function base(overrides: Partial<LearningEntry> = {}): LearningEntry {
  return {
    version: 1,
    ts: "2026-01-01T00:00:00.000Z",
    kind: "goal_armed",
    sessionID: "ses_test",
    goalID: "goal_x",
    condition: "make tests pass",
    lesson: "armed",
    ...overrides,
  } as LearningEntry
}

function verdict(reason: string, ts = "2026-01-01T00:01:00.000Z"): LearningEntry {
  return base({ kind: "turn_verdict", ts, turn: 1, verdict: "not_met", reason, lesson: `not met: ${reason}` }) as LearningEntry
}

function terminal(status: string, ts = "2026-01-01T00:05:00.000Z", goalID = "goal_x"): LearningEntry {
  return base({ kind: "goal_terminal", ts, goalID, status: status as GoalStatus, lesson: `terminal ${status}` }) as LearningEntry
}

const teardown = async () => { await cleanup() }
// bun:test runs files in one process; register cleanup via a final afterAll-equivalent test.
import { afterAll } from "bun:test"
afterAll(teardown)

describe("parseLearningEntries", () => {
  test("skips blank, malformed, non-object, unknown-kind and timestamp-less lines", () => {
    const text = [
      "",
      "{ not json",
      "[]",
      JSON.stringify({ kind: "mystery", ts: "2026-01-01T00:00:00Z", lesson: "x" }),
      JSON.stringify({ kind: "goal_armed", lesson: "no ts" }),
      serializeLearningEntry(base()).trim(),
    ].join("\n")
    const parsed = parseLearningEntries(text)
    expect(parsed.length).toBe(1)
    expect(parsed[0]?.kind).toBe("goal_armed")
  })

  test("empty and non-string inputs fail closed", () => {
    expect(parseLearningEntries("")).toEqual([])
    expect(parseLearningEntries("   \n  ")).toEqual([])
    expect(parseLearningEntries(undefined as unknown as string)).toEqual([])
  })
})

describe("normalizeReason", () => {
  test("lowercases and strips URLs, hashes, durations and punctuation for stable grouping", () => {
    expect(normalizeReason("  Missing verifier output at https://x.dev/a?b=1 (sha abcdef1234) after 90s! "))
      .toBe("missing verifier output at sha after")
    expect(normalizeReason("")).toBe("")
    expect(normalizeReason(undefined)).toBe("")
  })

  test("the 120-char cap never splits an astral letter", () => {
    const normalized = normalizeReason("a".repeat(119) + "\u{10400}")
    expect(normalized.length).toBeLessThanOrEqual(120)
    expect(normalized).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  test("memoizes on the trimmed reason so whitespace variants share one entry", () => {
    normalizeReasonMemo.clear()
    expect(normalizeReason("  Deployment failed  ")).toBe("deployment failed")
    expect(normalizeReasonMemo.size()).toBe(1)
    // The padded and bare forms are the same repeated reason: one cache key, one lookup.
    expect(normalizeReason("Deployment failed")).toBe("deployment failed")
    expect(normalizeReasonMemo.size()).toBe(1)
    // A genuinely different reason still adds its own entry.
    expect(normalizeReason("checks passed")).toBe("checks passed")
    expect(normalizeReasonMemo.size()).toBe(2)
    normalizeReasonMemo.clear()
  })
})

describe("summarizeOutcomeTelemetry", () => {
  test("empty or all-unknown entries yield an empty summary", () => {
    const empty = summarizeOutcomeTelemetry([])
    expect(empty.entries).toBe(0)
    expect(empty.terminalCounts).toEqual({})
    expect(empty.verdictCounts).toEqual({})
    expect(empty.failureThemes).toEqual([])
    expect(empty.timeToGreen.count).toBe(0)
    expect(formatOutcomeTelemetry(empty)).toBe("")
  })

  test("normalizeReason memo returns cold and warm results identical to an uncached oracle", () => {
    // Independent reimplementation of the six-pass normalization — the oracle for the bounded memo.
    const oracle = (reason: string | undefined): string => {
      if (!(typeof reason === "string" && reason.trim())) return ""
      return (reason ?? "")
        .toLowerCase()
        .replace(/https?:\/\/\S+/g, " ")
        .replace(/\b[0-9a-f]{7,40}\b/g, " ")
        .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|second|seconds|min|mins|minute|minutes|h|hr|hrs|hour|hours|day|days)\b/g, " ")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120)
    }
    const inputs = [
      undefined, "", "   ", "MISSING verifier output (30s)",
      "see https://example.com/run/42 for sha abc1234567890def",
      "flaky render snapshot mismatch", "the goal did not advance",
      "REPEAT reason with 12 hrs delay", "x".repeat(200),
    ]
    for (const input of inputs) {
      for (let pass = 0; pass < 2; pass++) expect(normalizeReason(input)).toBe(oracle(input))
    }
    // A summary over repeated reasons must be identical to the uncached path's grouped result.
    const repeated = Array.from({ length: 20 }, () => verdict("MISSING verifier output (30s)"))
    const s = summarizeOutcomeTelemetry(repeated)
    expect(s.verdictCounts.not_met).toBe(20)
    expect(s.failureThemes.length).toBe(1)
    expect(s.failureThemes[0]?.count).toBe(20)
  })

  test("groups not_met reasons into a taxonomy and flags recurring themes at the threshold", () => {
    const entries = [
      verdict("missing verifier output"),
      verdict("missing verifier output!"),
      verdict("MISSING verifier output (30s)"),
      verdict("different gap entirely"),
    ]
    const s = summarizeOutcomeTelemetry(entries)
    expect(s.verdictCounts.not_met).toBe(4)
    expect(s.failureThemes.length).toBe(2)
    expect(s.failureThemes[0]?.count).toBe(RECURRING_THEME_THRESHOLD)
    expect(s.failureThemes[0]?.recurring).toBe(true)
    expect(s.failureThemes[0]?.theme).toContain("missing verifier output")
    expect(s.failureThemes[1]?.count).toBe(1)
    expect(s.failureThemes[1]?.recurring).toBe(false)
  })

  test("equal-count themes tiebreak by code-unit order, not locale collation", () => {
    // ICU collation ranks "é" beside "e" (éclair before zebra); code-unit order ranks
    // "z" (0x7A) before "é" (0xE9). The tiebreak must not depend on the host locale.
    const s = summarizeOutcomeTelemetry([verdict("zebra failure"), verdict("éclair failure")])
    expect(s.failureThemes.map((t) => t.theme)).toEqual(["zebra failure", "éclair failure"])
  })

  test("a plain-object not_met verdict still lands in failureThemes after the guard removal", () => {
    // summarizeOutcomeTelemetry narrows `entry` with one isRecord guard at the top of the loop.
    // This plain object exercises that path: its reason must still be normalized and counted.
    const plain = {
      version: 1,
      ts: "2026-01-01T00:01:00.000Z",
      kind: "turn_verdict",
      sessionID: "ses_test",
      goalID: "goal_x",
      turn: 1,
      verdict: "not_met",
      reason: "flaky render snapshot mismatch",
      lesson: "not met: flaky render snapshot mismatch",
    }
    const s = summarizeOutcomeTelemetry([plain as LearningEntry])
    expect(s.verdictCounts.not_met).toBe(1)
    expect(s.failureThemes.length).toBe(1)
    expect(s.failureThemes[0]?.theme).toContain("flaky render snapshot mismatch")
  })

  test("ignores non-not_met verdicts when building the failure taxonomy", () => {
    const entries = [verdict("x"), base({ kind: "turn_verdict", verdict: "met", reason: "all good", lesson: "met" })]
    const s = summarizeOutcomeTelemetry(entries)
    expect(s.verdictCounts.met).toBe(1)
    expect(s.failureThemes.length).toBe(1) // only "x" from not_met
  })

  test("pairs goal_armed -> achieved by session+goal and computes a median time to green", () => {
    const armed1 = base({ goalID: "g1", ts: "2026-01-01T00:00:00.000Z" })
    const green1 = terminal("achieved", "2026-01-01T00:05:00.000Z", "g1")
    const armed2 = base({ goalID: "g2", ts: "2026-01-01T00:00:00.000Z" })
    const green2 = terminal("achieved", "2026-01-01T00:11:00.000Z", "g2")
    const s = summarizeOutcomeTelemetry([armed1, green1, armed2, green2])
    expect(s.timeToGreen.count).toBe(2)
    // sorted [5m, 11m]: statistical median is the mean of the two middle values -> 8m
    expect(s.timeToGreen.medianMs).toBe(8 * 60_000)
  })

  test("odd samples use the middle value; even samples average the two middle values", () => {
    const armed = (g: string) => base({ goalID: g, ts: "2026-01-01T00:00:00.000Z" })
    const green = (g: string, min: number) =>
      terminal("achieved", `2026-01-01T00:${String(min).padStart(2, "0")}:00.000Z`, g)
    const odd = summarizeOutcomeTelemetry([
      armed("a"), green("a", 5), armed("b"), green("b", 7), armed("c"), green("c", 11),
    ])
    expect(odd.timeToGreen.count).toBe(3)
    expect(odd.timeToGreen.medianMs).toBe(7 * 60_000)
    const even = summarizeOutcomeTelemetry([
      armed("a"), green("a", 5), armed("b"), green("b", 7), armed("c"), green("c", 11), armed("d"), green("d", 13),
    ])
    expect(even.timeToGreen.count).toBe(4)
    // sorted [5m, 7m, 11m, 13m] -> mean of 7m and 11m = 9m
    expect(even.timeToGreen.medianMs).toBe(9 * 60_000)
  })

  test("skips malformed timestamps, negative pairs and cross-goal pairings", () => {
    const entries = [
      base({ goalID: "g1", ts: "not-a-date" }),
      terminal("achieved", "2026-01-01T00:05:00.000Z"),
      base({ goalID: "g2", ts: "2026-01-01T00:00:00.000Z" }),
      terminal("achieved", "2026-01-01T00:01:00.000Z", "g2"),
      base({ goalID: "g3", ts: "2026-01-01T00:10:00.000Z" }),
      terminal("achieved", "2026-01-01T00:02:00.000Z", "g3"), // end before start -> skipped
      terminal("achieved", "2026-01-01T00:03:00.000Z"), // no armed entry for goalID goal_x -> skipped
    ]
    const s = summarizeOutcomeTelemetry(entries)
    expect(s.timeToGreen.count).toBe(1)
    expect(s.timeToGreen.medianMs).toBe(60_000)
  })

  test("counts a session_outcome-only achieved run toward time-to-green, and a pair only once", () => {
    const armed = base({ goalID: "g1", ts: "2026-01-01T00:00:00.000Z" })
    const sessionOnly = base({ kind: "session_outcome", ts: "2026-01-01T00:10:00.000Z", goalID: "g1", status: "achieved", lesson: "session" })
    const only = summarizeOutcomeTelemetry([armed, sessionOnly])
    expect(only.timeToGreen.count).toBe(1)
    expect(only.timeToGreen.medianMs).toBe(10 * 60_000)
    // The full pair (same ts) is one run, not two durations.
    const pair = summarizeOutcomeTelemetry([armed, terminal("achieved", "2026-01-01T00:10:00.000Z", "g1"), sessionOnly])
    expect(pair.timeToGreen.count).toBe(1)
    expect(pair.timeToGreen.medianMs).toBe(10 * 60_000)
  })

  test("deduplicates goal_terminal against session_outcome and detects recurring conditions", () => {
    const t = terminal("achieved")
    const so = base({ kind: "session_outcome", ts: t.ts, status: "achieved", lesson: "session" })
    const s = summarizeOutcomeTelemetry([t, so, base({ condition: "make tests pass" }), base({ condition: "Make tests pass!" })])
    expect(s.terminalCounts.achieved).toBe(1)
    expect(s.recurringConditions.length).toBe(1)
    expect(s.recurringConditions[0]?.count).toBe(4) // all four entries carry the same normalized condition
    expect(s.recurringConditions[0]?.condition).toContain("make tests pass")
  })

  test("parseLearningEntries and summarizeOutcomeTelemetry parse JSONL end to end", () => {
    const s = summarizeOutcomeTelemetry(parseLearningEntries([serializeLearningEntry(verdict("flaky test")), "{bad", ""].join("\n")))
    expect(s.entries).toBe(1)
    expect(s.failureThemes[0]?.theme).toBe("flaky test")
  })
})

describe("formatOutcomeTelemetry", () => {
  test("renders a compact block with all signals and caps at a code-point boundary", () => {
    const s = summarizeOutcomeTelemetry([
      base(), verdict("missing proof"), verdict("missing proof"), verdict("missing proof"),
      terminal("achieved", "2026-01-01T00:05:00.000Z"),
    ])
    const text = formatOutcomeTelemetry(s)
    expect(text).toContain("Outcome telemetry (from 5 journal entries)")
    expect(text).toContain("Terminal outcomes: achieved=1")
    expect(text).toContain("Turn verdicts: not_met=3")
    expect(text).toContain("(recurring)")
    expect(text).toContain("Time to green: median 5m 00s over 1 run")

    const short = formatOutcomeTelemetry(s, 60)
    expect(short.length).toBeLessThanOrEqual(60)
    expect(short.endsWith("…")).toBe(true)
    expect(formatOutcomeTelemetry(s, DEFAULT_TELEMETRY_MAX_CHARS).length).toBeGreaterThan(short.length)
  })

  test("never splits a multibyte code point when truncating", () => {
    const emoji = "\u{1F389}".repeat(200)
    const s = summarizeOutcomeTelemetry([verdict(emoji)])
    const short = formatOutcomeTelemetry(s, 40)
    expect(short.length).toBeLessThanOrEqual(40)
    expect(short).not.toContain("\uFFFD")
  })
})

describe("formatLearningsForPrompt", () => {
  test("stays bounded and focused: a few recent lessons plus compact telemetry", () => {
    const entries = Array.from({ length: 40 }, (_, i) =>
      verdict(`reason ${i}`, `2026-01-01T00:${String(i % 60).padStart(2, "0")}:00.000Z`),
    )
    const out = formatLearningsForPrompt(entries)
    expect(out).toContain("Recent learnings")
    expect(out).toContain("Outcome telemetry")
    expect(out).toContain("not met: reason 39") // newest lesson survives
    expect(out).not.toContain("not met: reason 0") // old lessons are not surfaced (telemetry themes are compact)
    expect(out.length).toBeLessThanOrEqual(PROMPT_LEARNINGS_MAX_CHARS + 80) // formatters' header lines
    expect(formatLearningsForPrompt([])).toBe("")
    // A smaller explicit budget is honored.
    expect(formatLearningsForPrompt(entries, 200).length).toBeLessThanOrEqual(280)
  })
})

describe("telemetry prompt integration", () => {
  test("the controller injects the telemetry block into a continuation prompt from one log read", async () => {
    const dir = await track()
    const logPath = join(dir, ".goal-loop", "learnings.jsonl")
    mkdirSync(join(dir, ".goal-loop"), { recursive: true })
    writeFileSync(logPath, [
      serializeLearningEntry(base({ goalID: "seeded", ts: "2026-01-01T00:00:00.000Z" })),
      serializeLearningEntry(verdict("missing verifier output", "2026-01-01T00:02:00.000Z")),
      serializeLearningEntry(verdict("missing verifier output", "2026-01-01T00:03:00.000Z")),
      serializeLearningEntry(verdict("missing verifier output", "2026-01-01T00:04:00.000Z")),
      serializeLearningEntry(terminal("achieved", "2026-01-01T00:06:00.000Z", "seeded")),
    ].join(""))
    const prompts: string[] = []
    const verdicts: EvaluationResult[] = [{ verdict: "not_met", reason: "still not done" }]
    const controller = new GoalController({
      config: resolveConfig({ learning: { enabled: true, path: ".goal-loop/learnings.jsonl" } }),
      directory: dir,
      commit: { required: false, branch: "dev", reason: "test" },
      clock: new FakeClock(),
      store: new GoalStore(new MemoryStorage(), () => {}),
      log: silentLog,
      newId: (() => { let n = 0; return () => `goal_${++n}` })(),
      session: {
        prompt: async () => {},
        synthetic: async (input: { text: string }) => void prompts.push(input.text),
        usage: async (): Promise<UsageSnapshot> => ({ cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }),
        compact: async () => {},
      },
      evaluator: {
        evaluate: async () => verdicts.shift() ?? ({ verdict: "not_met", reason: "no verdict queued" } as EvaluationResult),
      },
      background: { busy: async () => ({ subagents: 0, shells: 0 } as BackgroundWork) },
      emitter: { changed: () => {}, notice: () => {} },
    })
    await controller.command({ sessionID: "ses_test", text: "make tests pass", delivery: "steer" })
    controller.onExecutionStarted("ses_test")
    controller.onToolCalled("ses_test")
    await controller.onExecutionSucceeded("ses_test")
    await flush()

    const injected = prompts.join("\n")
    expect(injected).toContain("Outcome telemetry (from")
    expect(injected).toContain("(recurring)")
    expect(injected).toContain("Time to green")
    // The seeded log is still on disk and the runtime appended without corrupting it.
    const raw = await readFile(logPath, "utf8")
    expect(raw).toContain("missing verifier output")
  })
})

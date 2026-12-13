import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import { appendLearningEntry, buildGoalTerminalLearningEntry, buildSessionOutcomeLearningEntry, formatRecentLearnings, parseLearningEntries, readLearningEntriesTail, readLoggedTerminalGoalIDs, readRecentLearnings, serializeLearningEntry } from "../../src/core/telemetry/learning-log.ts"
import type { GoalRecord, UsageSnapshot } from "../../src/core/foundation/types.ts"
import { recentLearningsForPrompt, type LearningHost } from "../../src/runtime/controller/learning.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import type { BackgroundWork, Clock, EvaluationRequest, EvaluationResult, StoragePort } from "../../src/runtime/ports.ts"
import { GoalStore } from "../../src/runtime/store.ts"

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

class FakeClock implements Clock {
  t = 1_700_000_000_000
  private timers = new Map<number, { at: number; fn: () => void }>()
  private next = 1
  now = () => this.t
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++
    this.timers.set(id, { at: this.t + ms, fn })
    return id
  }
  clearTimeout = (id: unknown) => void this.timers.delete(id as number)
  async advance(ms: number) {
    this.t += ms
    for (const [id, timer] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at > this.t) continue
      this.timers.delete(id)
      timer.fn()
    }
    await flush()
  }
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

const baseRecord = (overrides: Partial<GoalRecord> = {}): GoalRecord => ({
  version: 1,
  id: "goal_test",
  sessionID: "ses_test",
  directory: "/tmp/project",
  condition: "all tests pass",
  status: "achieved",
  setAt: 1_700_000_000_000,
  startedAt: 1_700_000_000_000,
  endedAt: 1_700_000_030_000,
  turns: 2,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [],
  ...overrides,
})

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe("learning-log core", () => {
  test("buildGoalTerminalLearningEntry captures outcome and lesson for achieved goals", () => {
    const record = baseRecord({
      status: "achieved",
      reason: "bun run check passed",
      history: [{ turn: 2, verdict: "met", reason: "ok", at: 1_700_000_030_000, sha: "abc1234" }],
      final: { cost: 3, input: 300, output: 30, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    })
    const entry = buildGoalTerminalLearningEntry(record, 1_700_000_030_100)
    expect(entry.kind).toBe("goal_terminal")
    expect(entry.status).toBe("achieved")
    expect(entry.sessionID).toBe("ses_test")
    expect(entry.goalID).toBe("goal_test")
    expect(entry.condition).toBe("all tests pass")
    expect(entry.reason).toBe("bun run check passed")
    expect(entry.turns).toBe(2)
    expect(entry.elapsedMs).toBe(30_000)
    expect(entry.sha).toBe("abc1234")
    expect(entry.spend?.cost).toBe(3)
    expect(entry.lesson).toContain("Achieved")
    expect(entry.lesson).toContain("bun run check passed")

    // Non-finite metrics are omitted, never serialized as JSON null (NaN/Infinity stringify to null).
    const corrupt = buildGoalTerminalLearningEntry(baseRecord({ status: "achieved", turns: NaN, endedAt: Infinity }), 1_700_000_030_100)
    expect(corrupt.turns).toBeUndefined()
    expect(corrupt.elapsedMs).toBeUndefined()
    expect(serializeLearningEntry(corrupt)).not.toContain("null")
  })

  test("buildGoalTerminalLearningEntry records the terminal sha regardless of lastVerify state", () => {
    const history = [{ turn: 2, verdict: "met" as const, reason: "ok", at: 1_700_000_030_000, sha: "abc1234" }]
    const withFailingVerify = buildGoalTerminalLearningEntry(
      baseRecord({
        status: "achieved",
        history,
        lastVerify: { command: "bun run check", code: 1, at: 1_700_000_030_050 },
      }),
      1_700_000_030_100,
    )
    const withoutVerify = buildGoalTerminalLearningEntry(baseRecord({ status: "achieved", history }), 1_700_000_030_100)
    expect(withFailingVerify.sha).toBe("abc1234")
    expect(withoutVerify.sha).toBe("abc1234")
  })

  test("buildGoalTerminalLearningEntry reads the last history entry once", () => {
    const history = [{ turn: 2, verdict: "met" as const, reason: "ok", at: 1_700_000_030_000, sha: "abc1234" }]
    const originalAt = history.at.bind(history)
    let atCalls = 0
    history.at = (index) => {
      atCalls += 1
      return originalAt(index)
    }

    const entry = buildGoalTerminalLearningEntry(baseRecord({ status: "achieved", history }), 1_700_000_030_100)

    expect(entry.sha).toBe("abc1234")
    expect(atCalls).toBe(1)
  })

  test("buildGoalTerminalLearningEntry derives lessons for non-achieved outcomes without fabricating evidence", () => {
    const impossible = buildGoalTerminalLearningEntry(baseRecord({ status: "impossible", reason: "missing API key" }))
    expect(impossible.lesson).toContain("Judged impossible")
    expect(impossible.lesson).toContain("missing API key")

    const cleared = buildGoalTerminalLearningEntry(baseRecord({ status: "cleared", reason: "Replaced by a new goal." }))
    expect(cleared.lesson).toContain("Cleared before completion")

    const failed = buildGoalTerminalLearningEntry(baseRecord({ status: "failed", reason: "Goal failed after an unrecoverable error: auth." }))
    expect(failed.lesson).toContain("Failed due to unrecoverable error")
  })

  test("buildTurnVerdictLearningEntry captures per-turn verdicts and lessons", () => {
    const { buildTurnVerdictLearningEntry } = require("../../src/core/telemetry/learning-log.ts") as typeof import("../../src/core/telemetry/learning-log.ts")
    const record = baseRecord({ status: "active", condition: "add tests" })
    const verdictEntry = {
      turn: 1,
      verdict: "not_met" as const,
      reason: "tests missing for edge cases",
      at: 1_700_000_010_000,
      toolCalls: 4,
      sha: "abc1234",
      spend: { cost: 0.2, input: 20, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    }
    const entry = buildTurnVerdictLearningEntry(record, verdictEntry, 1_700_000_010_100)
    expect(entry.kind).toBe("turn_verdict")
    expect(entry.turn).toBe(1)
    expect(entry.verdict).toBe("not_met")
    expect(entry.reason).toContain("edge cases")
    expect(entry.toolCalls).toBe(4)
    expect(entry.sha).toBe("abc1234")
    expect(entry.lesson).toContain("Turn verdict not met")
    expect(entry.lesson).toContain("close the stated evidence gaps")

    const metEntry = buildTurnVerdictLearningEntry(record, { ...verdictEntry, verdict: "met", reason: "all checks passed" }, 1_700_000_010_200)
    expect(metEntry.lesson).toContain("Turn verdict met")
    const impEntry = buildTurnVerdictLearningEntry(record, { ...verdictEntry, verdict: "impossible", reason: "API unavailable" }, 1_700_000_010_300)
    expect(impEntry.lesson).toContain("Turn verdict impossible")

    // Non-finite turn metrics never serialize as JSON null: optional toolCalls is omitted,
    // required turn/elapsedMs fall back to 0.
    const corrupt = buildTurnVerdictLearningEntry(record, { ...verdictEntry, turn: NaN, at: NaN, toolCalls: Infinity }, 1_700_000_010_400)
    expect(corrupt.toolCalls).toBeUndefined()
    expect(corrupt.turn).toBe(0)
    expect(corrupt.elapsedMs).toBe(0)
    expect(serializeLearningEntry(corrupt)).not.toContain("null")
  })

  test("serializeLearningEntry and appendLearningEntry write JSONL", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-log-"))
    dirs.push(dir)
    const file = join(dir, "nested", "learnings.jsonl")
    const entry = buildGoalTerminalLearningEntry(baseRecord({ status: "achieved", reason: "done" }), 1_700_000_030_100)
    const line = serializeLearningEntry(entry)
    expect(line.endsWith("\n")).toBe(true)
    expect(JSON.parse(line)).toMatchObject({ kind: "goal_terminal", status: "achieved" })

    appendLearningEntry(file, entry)
    appendLearningEntry(file, { ...entry, reason: "done again" })
    const text = await readFile(file, "utf8")
    const rows = text.trim().split("\n").map((l) => JSON.parse(l))
    expect(rows).toHaveLength(2)
    expect(rows[0]?.kind).toBe("goal_terminal")
    expect(rows[1]?.reason).toBe("done again")
  })

  test("appendLearningEntry after a torn journal tail keeps the new entry on its own line", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-torn-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    const entry = buildGoalTerminalLearningEntry(baseRecord({ status: "achieved", reason: "done" }), 1_700_000_030_100)
    // Crash-torn last line (partial JSON, no newline): the next append must separate, not glue.
    await Bun.write(file, '{"version":1,"ts":"2026-01-01T00:00:00.000Z","kind":"goal_terminal","sess')
    appendLearningEntry(file, entry)
    const lines = (await readFile(file, "utf8")).split("\n")
    expect(lines[0]).toBe('{"version":1,"ts":"2026-01-01T00:00:00.000Z","kind":"goal_terminal","sess')
    expect(JSON.parse(lines[1] as string)).toMatchObject({ kind: "goal_terminal", status: "achieved" })
    expect([...readLoggedTerminalGoalIDs(file)]).toEqual([entry.goalID])
  })

  test("readLoggedTerminalGoalIDs confirms only outcomes that reached the journal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-ids-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    expect(readLoggedTerminalGoalIDs(file).size).toBe(0) // missing journal fails closed
    await Bun.write(file, [
      JSON.stringify(buildGoalTerminalLearningEntry(baseRecord({ id: "done" }))),
      JSON.stringify(buildSessionOutcomeLearningEntry(baseRecord({ id: "session" }))),
      JSON.stringify({ version: 1, ts: "now", kind: "goal_armed", sessionID: "s", goalID: "armed", lesson: "x" }),
      "{broken json",
      JSON.stringify({ version: 9, ts: "now", kind: "goal_terminal", sessionID: "s", goalID: "wrong-version", lesson: "x" }),
      "",
    ].join("\n"))
    const ids = readLoggedTerminalGoalIDs(file)
    expect([...ids].sort()).toEqual(["done", "session"])
  })

  test("a non-missing terminal-ids read failure is reported through onError; a missing journal stays silent", async () => {
    // A directory where the journal file belongs fails readFileSync with EISDIR, not ENOENT. Folding
    // that to an empty set silently read as "no confirmed outcomes", so restore-time pruning kept
    // journal-confirmed terminal records forever with no trace.
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-ids-err-"))
    dirs.push(dir)
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    expect(readLoggedTerminalGoalIDs(join(dir, "missing.jsonl"), onError).size).toBe(0)
    expect(reported).toEqual([])

    mkdirSync(join(dir, "learnings.jsonl"))
    expect(readLoggedTerminalGoalIDs(join(dir, "learnings.jsonl"), onError).size).toBe(0)
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("EISDIR")
  })

  test("a throwing onError hook does not break the terminal-ids read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-ids-err-"))
    dirs.push(dir)
    mkdirSync(join(dir, "learnings.jsonl"))
    const ids = readLoggedTerminalGoalIDs(join(dir, "learnings.jsonl"), () => {
      throw new Error("hook failed")
    })
    expect(ids.size).toBe(0)
  })

  test("malformed journal lines are traced once through onError; whitespace-prefixed entries still count", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-ids-shape-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    await Bun.write(file, [
      JSON.stringify(buildGoalTerminalLearningEntry(baseRecord({ id: "done" }))),
      `  ${JSON.stringify(buildGoalTerminalLearningEntry(baseRecord({ id: "spaced" })))}`,
      "{broken json",
      "42",
      "[]",
      "",
    ].join("\n"))
    const reported: unknown[] = []
    const ids = readLoggedTerminalGoalIDs(file, (error) => {
      reported.push(error)
    })
    expect([...ids].sort()).toEqual(["done", "spaced"])
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("learning journal has invalid shape: 3 malformed line(s)")
    // A throwing hook is fenced for the shape report too.
    expect([...readLoggedTerminalGoalIDs(file, () => {
      throw new Error("hook failed")
    })].sort()).toEqual(["done", "spaced"])
  })

  test("parseLearningEntries reports malformed/non-object lines once and fences a throwing hook", () => {
    const valid = serializeLearningEntry(buildGoalTerminalLearningEntry(baseRecord({ id: "done" })))
    const text = [valid, "{bad", "42", "[]", JSON.stringify({ kind: "future_kind", ts: "2026-01-01T00:00:00.000Z" })].join("\n")
    const reported: unknown[] = []
    const entries = parseLearningEntries(text, (error) => {
      reported.push(error)
    })
    expect(entries).toHaveLength(1)
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("learning journal has invalid shape: 3 malformed line(s)")
    expect(parseLearningEntries(text, () => {
      throw new Error("hook failed")
    })).toHaveLength(1)
    expect(parseLearningEntries(text)).toHaveLength(1) // no callback: silent as before
  })

  test("tail and recent readers trace malformed lines once through onError", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-shape-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    await Bun.write(file, [serializeLearningEntry(buildGoalTerminalLearningEntry(baseRecord({ id: "done" }))), "{bad", "42"].join("\n") + "\n")
    const tailReported: unknown[] = []
    expect(readLearningEntriesTail(file, undefined, (error) => {
      tailReported.push(error)
    })).toHaveLength(1)
    expect(tailReported).toHaveLength(1)
    expect(String(tailReported[0])).toContain("learning journal has invalid shape: 2 malformed line(s)")
    const recentReported: unknown[] = []
    expect(readRecentLearnings(file, 6, (error) => {
      recentReported.push(error)
    })).toHaveLength(1)
    expect(recentReported).toHaveLength(1)
    expect(String(recentReported[0])).toContain("learning journal has invalid shape: 2 malformed line(s)")
  })

  test("buildSessionOutcomeLearningEntry captures session-level outcome and lesson", () => {
    const record = baseRecord({
      status: "achieved",
      turns: 4,
      startedAt: 1_700_000_000_000,
      endedAt: 1_700_000_120_000,
      reason: "all conditions met",
    })
    const entry = buildSessionOutcomeLearningEntry(record, 1_700_000_120_100)
    expect(entry.kind).toBe("session_outcome")
    expect(entry.status).toBe("achieved")
    expect(entry.turns).toBe(4)
    expect(entry.elapsedMs).toBe(120_000)
    expect(entry.lesson).toContain("Session outcome")
    expect(entry.lesson).toContain("next sessions")
  })

  test("appendLearningEntry is best-effort and never throws on bad paths", () => {
    const entry = buildGoalTerminalLearningEntry(baseRecord({ status: "cleared", reason: "x" }))
    expect(() => appendLearningEntry("", entry)).not.toThrow()
    expect(() => appendLearningEntry(undefined, entry)).not.toThrow()
  })

  test("appendLearningEntry recreates its ensured directory after it vanishes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-retry-"))
    dirs.push(dir)
    const nested = join(dir, "nested")
    const journal = join(nested, "learnings.jsonl")
    const entry = buildGoalTerminalLearningEntry(baseRecord({ status: "achieved", reason: "done" }), 1_700_000_030_100)
    appendLearningEntry(journal, entry) // ensures the directory
    await rm(nested, { recursive: true, force: true })
    // The ensured directory is gone: the one retry must recreate it and land the entry.
    appendLearningEntry(journal, { ...entry, reason: "after the directory vanished" })
    const rows = (await readFile(journal, "utf8")).trim().split("\n").map((l) => JSON.parse(l))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reason).toBe("after the directory vanished")
  })

  test("a retry that cannot recreate the directory is warned, never thrown", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-retry-fail-"))
    dirs.push(dir)
    const nested = join(dir, "nested")
    const journal = join(nested, "learnings.jsonl")
    const entry = buildGoalTerminalLearningEntry(baseRecord({ status: "cleared", reason: "x" }))
    appendLearningEntry(journal, entry) // ensures the directory
    await rm(nested, { recursive: true, force: true })
    const warnings: unknown[][] = []
    const original = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args)
    chmodSync(dir, 0o500) // the retry's mkdir now fails
    try {
      expect(() => appendLearningEntry(journal, { ...entry, reason: "still best effort" })).not.toThrow()
    } finally {
      chmodSync(dir, 0o700)
      console.warn = original
    }
    expect(warnings).toHaveLength(1)
    expect(String(warnings[0]?.[0])).toBe("learning log append retry failed")
  })

  test("readRecentLearnings and formatRecentLearnings surface recent lessons for feedback", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-recent-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    const goal = buildGoalTerminalLearningEntry(baseRecord({ status: "achieved", reason: "done" }), 1_700_000_030_100)
    const turn = {
      ...buildGoalTerminalLearningEntry(baseRecord({ status: "cleared", reason: "x" })),
      kind: "turn_verdict" as const,
      turn: 1,
      verdict: "not_met" as const,
      lesson: "Turn verdict not met: missing proof. Lesson: add concrete evidence.",
      ts: "2026-01-01T00:00:00.000Z",
    }
    appendLearningEntry(file, goal)
    // write a raw turn_verdict-like entry
    const { writeFile } = await import("node:fs/promises")
    await writeFile(file, serializeLearningEntry(goal) + JSON.stringify(turn) + "\n")
    const recent = readRecentLearnings(file, 5)
    expect(recent.length).toBe(2)
    expect(recent[1]?.lesson).toContain("missing proof")
    const formatted = formatRecentLearnings(recent)
    expect(formatted).toContain("Recent learnings")
    expect(formatted).toContain("apply them to improve this turn")
    expect(formatted).toContain("missing proof")
    expect(formatRecentLearnings([])).toBe("")
    expect(readRecentLearnings(undefined, 5)).toEqual([])
  })

  test("readRecentLearnings picks recent entries by ts, not journal position", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-recent-ts-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    const { writeFile } = await import("node:fs/promises")
    // File order deliberately disagrees with ts: concurrent appends to the
    // shared journal can land out of ts order, so position is not recency.
    // Equal ts keeps append order (stable sort).
    const line = (ts: string, lesson: string) =>
      `${JSON.stringify({ version: 1, kind: "turn_verdict", ts, turn: 1, verdict: "not_met", sessionID: "s", goalID: "g", condition: "c", lesson })}\n`
    await writeFile(
      file,
      line("2026-03-01T00:00:00.000Z", "newest by ts") +
        line("2026-01-01T00:00:00.000Z", "oldest by ts") +
        line("2026-02-01T00:00:00.000Z", "middle by ts") +
        line("2026-02-01T00:00:00.000Z", "middle tie later by append"),
    )
    expect(readRecentLearnings(file, 2).map((entry) => entry.lesson)).toEqual(["middle tie later by append", "newest by ts"])
    expect(readRecentLearnings(file, 5).map((entry) => entry.lesson)).toEqual(["oldest by ts", "middle by ts", "middle tie later by append", "newest by ts"])
  })

  test("readLearningEntriesTail reads only complete tail lines and falls back for small files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-tail-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    const { writeFile } = await import("node:fs/promises")
    const line = (i: number) => `${JSON.stringify({ version: 1, kind: "turn_verdict", ts: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`, sessionID: "s", goalID: "g", condition: "c", lesson: `lesson-${i}` })}\n`
    let text = ""
    for (let i = 0; i < 100; i++) text += line(i)
    await writeFile(file, text)
    // File smaller than the window → full read, all entries.
    expect(readLearningEntriesTail(file).length).toBe(100)
    expect(readLearningEntriesTail(file)[0]).toMatchObject({ lesson: "lesson-0" })
    // Tiny window → only complete lines inside it; the partial first line is dropped, the last line survives.
    const tail = readLearningEntriesTail(file, 400)
    expect(tail.length).toBeGreaterThan(0)
    expect(tail.length).toBeLessThan(100)
    expect(tail.at(-1)).toMatchObject({ lesson: "lesson-99" })
    for (const entry of tail) expect((entry as { lesson?: string }).lesson).toMatch(/^lesson-\d+$/)
    // A partial trailing line from a concurrent append is ignored.
    await writeFile(file, text + '{"version":1,"kind":"turn_verdict"')
    const tail2 = readLearningEntriesTail(file, 400)
    for (const entry of tail2) expect((entry as { lesson?: string }).lesson).toMatch(/^lesson-\d+$/)
    // Bad paths fail closed.
    expect(readLearningEntriesTail(undefined)).toEqual([])
    expect(readLearningEntriesTail(join(dir, "missing.jsonl"))).toEqual([])
  })

  test("a non-missing tail-read failure is reported through onError; a missing journal stays silent", async () => {
    // A directory where the journal file belongs fails stat/read with EISDIR, not ENOENT. Folding that
    // to [] silently read as "no learnings" and stripped the evaluator prompt of its lessons with no
    // trace, while writes to the same journal already warn.
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-tail-err-"))
    dirs.push(dir)
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    expect(readLearningEntriesTail(join(dir, "missing.jsonl"), undefined, onError)).toEqual([])
    expect(reported).toEqual([])

    mkdirSync(join(dir, "learnings.jsonl"))
    expect(readLearningEntriesTail(join(dir, "learnings.jsonl"), undefined, onError)).toEqual([])
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("EISDIR")
  })

  test("a throwing onError hook does not break the tail read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-tail-err-"))
    dirs.push(dir)
    mkdirSync(join(dir, "learnings.jsonl"))
    const entries = readLearningEntriesTail(join(dir, "learnings.jsonl"), undefined, () => {
      throw new Error("hook failed")
    })
    expect(entries).toEqual([])
  })

  test("a non-missing recent-learnings read failure is reported through onError; a missing journal stays silent", async () => {
    // Sibling readers (tail, terminal IDs) already report non-ENOENT failures; folding EISDIR to []
    // here read as "no recent learnings" with no trace.
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-recent-err-"))
    dirs.push(dir)
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    expect(readRecentLearnings(join(dir, "missing.jsonl"), 5, onError)).toEqual([])
    expect(reported).toEqual([])

    mkdirSync(join(dir, "learnings.jsonl"))
    expect(readRecentLearnings(join(dir, "learnings.jsonl"), 5, onError)).toEqual([])
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("EISDIR")
  })

  test("a throwing onError hook does not break the recent-learnings read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-recent-err-"))
    dirs.push(dir)
    mkdirSync(join(dir, "learnings.jsonl"))
    const recent = readRecentLearnings(join(dir, "learnings.jsonl"), 5, () => {
      throw new Error("hook failed")
    })
    expect(recent).toEqual([])
  })

  test("formatRecentLearnings never splits a surrogate pair at the character budget", () => {
    const { formatRecentLearnings: fmt } = require("../../src/core/telemetry/learning-log.ts") as typeof import("../../src/core/telemetry/learning-log.ts")
    const lesson = `x${"\u{1F389}".repeat(400)}y`
    const out = fmt([{ kind: "goal_armed", ts: "2026-01-01T00:00:00Z", lesson }], 120)
    expect(out.length).toBeLessThan(lesson.length)
    const body = out.split("\n").at(-1) ?? ""
    expect(body.endsWith("…")).toBe(true)
    let loneSurrogate = false
    for (let i = 0; i < body.length; i++) {
      const c = body.charCodeAt(i) ?? 0
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = body.charCodeAt(i + 1) ?? 0
        if (next < 0xdc00 || next > 0xdfff) loneSurrogate = true
      } else if (c >= 0xdc00 && c <= 0xdfff) {
        const prev = body.charCodeAt(i - 1) ?? 0
        if (prev < 0xd800 || prev > 0xdbff) loneSurrogate = true
      }
    }
    expect(loneSurrogate).toBe(false)
  })
})

function harness(dir: string, options: Record<string, unknown> = {}) {
  const { probe, ...configOptions } = options
  const clock = new FakeClock()
  const verdicts: Array<EvaluationResult | Error> = []
  const requests: EvaluationRequest[] = []
  const notices: Array<{ kind: string; title: string; message: string }> = []
  const storage = new MemoryStorage()
  const store = new GoalStore(storage, () => {})
  let work: BackgroundWork = { subagents: 0, shells: 0 }
  let usage: UsageSnapshot | undefined = { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  const controller = new GoalController({
    config: resolveConfig({ learning: { enabled: true, path: ".goal-loop/learnings.jsonl" }, ...configOptions }),
    probe: probe === true,
    directory: dir,
    commit: { required: false, branch: "dev", reason: "test" },
    clock,
    store,
    log: silentLog,
    newId: (() => { let n = 0; return () => `goal_${++n}` })(),
    session: {
      prompt: async () => {},
      synthetic: async () => {},
      usage: async () => usage,
      compact: async () => {},
    },
    evaluator: {
      evaluate: async (request) => {
        requests.push(request)
        const next = verdicts.shift()
        if (!next) throw new Error("no verdict queued")
        if (next instanceof Error) throw next
        return next
      },
    },
    background: { busy: async () => work },
    emitter: { changed: () => {}, notice: (n) => void notices.push(n as any) },
  })
  const turn = async (tools = 1) => {
    controller.onExecutionStarted("ses_test")
    for (let i = 0; i < tools; i++) controller.onToolCalled("ses_test")
    await controller.onExecutionSucceeded("ses_test")
    await flush()
  }
  return { clock, controller, verdicts, requests, notices, storage, store, turn, setWork: (w: BackgroundWork) => void (work = w), setUsage: (u: UsageSnapshot | undefined) => void (usage = u) }
}

describe("learning-log runtime emission", () => {
  test("writes a goal_terminal entry when a goal is achieved", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-rt-"))
    dirs.push(dir)
    const h = harness(dir)
    await h.controller.command({ sessionID: "ses_test", text: "make tests pass", delivery: "steer" })
    h.verdicts.push({ verdict: "met", reason: "all checks green" })
    await h.turn()
    const text = await readFile(join(dir, ".goal-loop/learnings.jsonl"), "utf8")
    const rows = text.trim().split("\n").map((l) => JSON.parse(l))
    const armedRows = rows.filter((r) => r.kind === "goal_armed")
    const turnRows = rows.filter((r) => r.kind === "turn_verdict")
    const goalRows = rows.filter((r) => r.kind === "goal_terminal")
    const sessionRows = rows.filter((r) => r.kind === "session_outcome")
    expect(armedRows.length).toBeGreaterThanOrEqual(1)
    expect(turnRows.length).toBeGreaterThanOrEqual(1)
    expect(turnRows.some((r) => r.verdict === "met")).toBe(true)
    expect(goalRows.length).toBeGreaterThanOrEqual(1)
    expect(sessionRows.length).toBeGreaterThanOrEqual(1)
    const last = goalRows[goalRows.length - 1]
    expect(last.status).toBe("achieved")
    expect(last.condition).toBe("make tests pass")
    expect(last.lesson).toContain("Achieved")
    expect(sessionRows[sessionRows.length - 1]?.lesson).toContain("Session outcome")
  })

  test("probe mode writes no learning entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-probe-"))
    dirs.push(dir)
    const h = harness(dir, { probe: true })
    await h.controller.command({ sessionID: "ses_test", text: "make tests pass", delivery: "steer" })
    h.verdicts.push({ verdict: "met", reason: "all checks green" })
    await h.turn()
    // Read-only storage end to end: arming and the verdict must not append to the live journal.
    expect(existsSync(join(dir, ".goal-loop/learnings.jsonl"))).toBe(false)
  })

  test("writes a goal_terminal entry when a goal is cleared", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-rt-"))
    dirs.push(dir)
    const h = harness(dir)
    await h.controller.command({ sessionID: "ses_test", text: "ship feature", delivery: "steer" })
    await h.controller.command({ sessionID: "ses_test", text: "/goal clear", delivery: "steer" })
    const text = await readFile(join(dir, ".goal-loop/learnings.jsonl"), "utf8")
    const rows = text.trim().split("\n").map((l) => JSON.parse(l))
    const cleared = rows.find((r) => r.kind === "goal_terminal" && r.status === "cleared")
    expect(cleared).toMatchObject({
      kind: "goal_terminal",
      status: "cleared",
      condition: "ship feature",
      sessionID: "ses_test",
    })
    expect(cleared.lesson).toContain("Cleared")
  })

  test("anchors the journal at the repo root when armed from a subfolder", async () => {
    const root = await mkdtemp(join(tmpdir(), "goal-learning-subdir-"))
    dirs.push(root)
    // A minimal git repo (the same markers findRepository reads) with a docs/ subfolder.
    const git = join(root, ".git")
    mkdirSync(join(git, "refs", "heads"), { recursive: true })
    writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
    writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
    const docs = join(root, "docs")
    mkdirSync(docs, { recursive: true })

    // The session's directory is the subfolder where OpenCode was launched.
    const h = harness(docs)
    await h.controller.command({ sessionID: "ses_test", text: "make tests pass", delivery: "steer" })
    h.verdicts.push({ verdict: "met", reason: "all checks green" })
    await h.turn()

    // The journal lands at the repository root, never in the launch subfolder.
    expect((await readFile(join(root, ".goal-loop/learnings.jsonl"), "utf8")).trim().length).toBeGreaterThan(0)
    await expect(readFile(join(docs, ".goal-loop/learnings.jsonl"), "utf8")).rejects.toThrow()
  })

  test("does not write when learning log is disabled", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-rt-"))
    dirs.push(dir)
    const h = harness(dir, { learning: { enabled: false } })
    await h.controller.command({ sessionID: "ses_test", text: "do thing", delivery: "steer" })
    h.verdicts.push({ verdict: "met", reason: "ok" })
    await h.turn()
    await expect(readFile(join(dir, ".goal-loop/learnings.jsonl"), "utf8")).rejects.toThrow()
  })

  test("writes nothing in a protected root (home)", async () => {
    const home = await mkdtemp(join(tmpdir(), "goal-learning-home-"))
    dirs.push(home)
    const savedHome = process.env.HOME
    const savedOverride = process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    process.env.HOME = home
    delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    try {
      const h = harness(home)
      await h.controller.command({ sessionID: "ses_test", text: "make tests pass", delivery: "steer" })
      h.verdicts.push({ verdict: "met", reason: "all checks green" })
      await h.turn()
      await expect(readFile(join(home, ".goal-loop/learnings.jsonl"), "utf8")).rejects.toThrow()
    } finally {
      process.env.HOME = savedHome
      if (savedOverride === undefined) delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
      else process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = savedOverride
    }
  })

  test("a failed prompt-read resolution folds to no learnings but is warned, like the write path", () => {
    const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
    const host = {
      deps: {
        config: resolveConfig({ learning: { enabled: true, path: ".goal-loop/learnings.jsonl" } }),
        directory: "/tmp/project",
        log: {
          info() {},
          warn(message: string, fields?: Record<string, unknown>) { warnings.push({ message, fields }) },
          error() {},
        },
      },
      directoryFor: () => { throw new Error("host detached") },
    } as unknown as LearningHost
    // Resolution failures on the write path already warn via appendLearning; the prompt read
    // must not silently drop the learnings block on the same failure.
    expect(recentLearningsForPrompt(host, baseRecord())).toBeUndefined()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.message).toContain("learning log prompt read failed")
    expect(warnings[0]?.fields?.sessionID).toBe("ses_test")
  })

  test("a missing journal on the prompt read stays silent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-prompt-"))
    dirs.push(dir)
    const warnings: string[] = []
    const host = {
      deps: {
        config: resolveConfig({ learning: { enabled: true, path: ".goal-loop/learnings.jsonl" } }),
        directory: dir,
        log: {
          info() {},
          warn(message: string) { warnings.push(message) },
          error() {},
        },
      },
      directoryFor: () => dir,
    } as unknown as LearningHost
    // No journal yet is the ordinary first-run case: no learnings, no warning.
    expect(recentLearningsForPrompt(host, baseRecord())).toBeUndefined()
    expect(warnings).toEqual([])
  })
})

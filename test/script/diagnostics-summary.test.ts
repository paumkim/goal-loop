/**
 * Unit tests for the read-only diagnostics report. Importing the module has no side effects —
 * main() only runs under import.meta.main, so no filesystem scan happens on import.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  formatLearningsDigest,
  formatRuntimeReport,
  formatSummary,
  loadArtifacts,
  resolveRuntimeRoot,
  runtimePaths,
  summarizeArtifacts,
} from "../../script/diag/diagnostics-summary.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "goal-diag-"))
  scratchDirs.push(dir)
  return dir
}

const artifact = (extra: Record<string, unknown> = {}) => ({
  signature: "reason:same missing test evidence",
  kind: "reason",
  verdictReason: "same missing test evidence",
  condition: "fix the failing tests",
  at: "2026-11-25T08:14:20.326Z",
  ...extra,
})

describe("loadArtifacts", () => {
  test("a missing directory loads nothing", () => {
    expect(loadArtifacts(join(scratch(), "absent"))).toEqual([])
  })

  test("skips non-JSON files and unparseable artifacts without hiding valid ones", () => {
    const dir = scratch()
    writeFileSync(join(dir, "notes.txt"), "ignore me")
    writeFileSync(join(dir, "broken.json"), "{not json")
    writeFileSync(join(dir, "good.json"), JSON.stringify(artifact()))
    expect(loadArtifacts(dir)).toHaveLength(1)
  })

  test("onSkipped fires once per skipped file while valid artifacts still load", () => {
    const dir = scratch()
    writeFileSync(join(dir, "broken.json"), "{not json")
    writeFileSync(join(dir, "array.json"), JSON.stringify([1, 2]))
    writeFileSync(join(dir, "scalar.json"), "42")
    writeFileSync(join(dir, "good.json"), JSON.stringify(artifact()))
    const skipped: string[] = []
    const loaded = loadArtifacts(dir, (file) => skipped.push(file))
    expect(loaded).toHaveLength(1)
    expect(skipped.map((f) => f.split("/").at(-1)).sort()).toEqual(["array.json", "broken.json", "scalar.json"])
  })

  test("wrong-typed fields are dropped from kept artifacts", () => {
    const dir = scratch()
    writeFileSync(
      join(dir, "bad-fields.json"),
      JSON.stringify({ signature: "reason:x", kind: 7, verdictReason: "why", condition: {}, at: 123, count: "3", turn: null }),
    )
    expect(loadArtifacts(dir)).toEqual([{ signature: "reason:x", verdictReason: "why" }])
  })

  test("main reports skipped files on stderr, one line per file", () => {
    const dir = scratch()
    writeFileSync(join(dir, "broken.json"), "{not json")
    writeFileSync(join(dir, "good.json"), JSON.stringify(artifact()))
    const script = join(import.meta.dir, "..", "..", "script", "diag", "diagnostics-summary.ts")
    const result = spawnSync("bun", [script, dir], { encoding: "utf8" })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("artifacts: 1")
    expect(result.stderr).toContain("skipped diagnostic artifact")
    expect(result.stderr).toContain("broken.json")
  })
})

describe("summarizeArtifacts", () => {
  test("collapses the same signature into one row with its file count", () => {
    const summary = summarizeArtifacts([artifact({ turn: 3 }), artifact({ turn: 4 }), artifact({ signature: "verify:build", kind: "verification" })])
    expect(summary.total).toBe(3)
    expect(summary.signatures).toEqual([
      { key: "reason:same missing test evidence", count: 2 },
      { key: "verify:build", count: 1 },
    ])
    expect(summary.kinds).toEqual([
      { key: "reason", count: 2 },
      { key: "verification", count: 1 },
    ])
    expect(summary.latestAt).toBe("2026-11-25T08:14:20.326Z")
  })

  test("malformed direct-caller artifacts do not crash tally or latestAt", () => {
    const malformed = [
      { kind: 7, signature: {}, condition: null, verdictReason: ["x"], at: 99 },
      null,
      artifact({ kind: "reason" }),
    ] as unknown as Parameters<typeof summarizeArtifacts>[0]
    const summary = summarizeArtifacts(malformed)
    expect(summary.total).toBe(3)
    expect(summary.kinds).toEqual([{ key: "reason", count: 1 }])
    expect(summary.latestAt).toBe("2026-11-25T08:14:20.326Z")
  })

  test("an empty trail has no patterns and no latest timestamp", () => {
    expect(summarizeArtifacts([])).toEqual({ total: 0, kinds: [], signatures: [], conditions: [], reasons: [] })
  })

  test("equal counts tiebreak by code-unit order, not locale collation", () => {
    // ICU localeCompare ranks "apple" before "Zebra" (case-insensitive primary); code-unit order
    // puts "Zebra" (Z=90) before "apple" (a=97) on every machine and locale.
    const summary = summarizeArtifacts([artifact({ kind: "apple" }), artifact({ kind: "Zebra" })])
    expect(summary.kinds).toEqual([
      { key: "Zebra", count: 1 },
      { key: "apple", count: 1 },
    ])
  })
})

describe("formatSummary", () => {
  test("an empty directory says so explicitly", () => {
    const text = formatSummary(summarizeArtifacts([]), "/repo/.goal-loop/diagnostics")
    expect(text).toContain("artifacts: 0")
    expect(text).toContain("no repeated-failure diagnostics recorded")
    expect(text).not.toContain("top signatures")
  })

  test("reports the dominant pattern first and caps the row list", () => {
    const many = Array.from({ length: 12 }, (_, i) => artifact({ signature: `reason:turn ${i} still failing`, verdictReason: `turn ${i} still failing` }))
    many.push(artifact(), artifact(), artifact())
    const text = formatSummary(summarizeArtifacts(many), "/d")
    expect(text).toContain("artifacts: 15")
    expect(text).toContain("top signatures:")
    expect(text).toMatch(/3  reason:same missing test evidence/)
    expect(text).toContain("... 3 more")
    expect(text).toContain("latest: 2026-11-25T08:14:20.326Z")
  })
})

const run = (command: string, args: readonly string[], cwd: string) => {
  const completed = spawnSync(command, args, { cwd, encoding: "utf8" })
  if (completed.status !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${completed.stderr}`)
  return completed
}

/** A real git repo with one commit plus a linked worktree of it. Returns both roots. */
const repoWithWorktree = (): { main: string; worktree: string } => {
  const main = scratch()
  run("git", ["init", "-q"], main)
  writeFileSync(join(main, "seed.txt"), "seed\n")
  run("git", ["add", "."], main)
  run("git", ["-c", "user.name=diag", "-c", "user.email=diag@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "seed"], main)
  const worktree = join(scratch(), "wt")
  run("git", ["worktree", "add", "-q", worktree, "-b", "wt-branch"], main)
  return { main, worktree }
}

const journalEntry = (extra: Record<string, unknown>) => ({
  version: 1,
  ts: "2026-12-01T00:00:00.000Z",
  kind: "turn_verdict",
  sessionID: "ses_1",
  goalID: "goal_1",
  condition: "fix the failing tests",
  turn: 1,
  verdict: "not_met",
  reason: "tests still fail",
  lesson: "tests still fail",
  ...extra,
})

/** Write a JSONL journal under `dir` and return its path. */
const journal = (dir: string, entries: readonly Record<string, unknown>[]): string => {
  const file = join(dir, "learnings.jsonl")
  writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n")
  return file
}

describe("resolveRuntimeRoot", () => {
  test("a plain directory resolves to itself", () => {
    const dir = scratch()
    expect(resolveRuntimeRoot(dir)).toBe(dir)
  })

  test("the main checkout resolves to itself", () => {
    const { main } = repoWithWorktree()
    expect(resolveRuntimeRoot(main)).toBe(main)
  })

  test("a linked worktree resolves to the main checkout, not its own root", () => {
    // The regression: runtime state is gitignored and written only at the main checkout, so a
    // worktree-local read reports an empty history that looks like nothing ever happened.
    const { main, worktree } = repoWithWorktree()
    expect(resolveRuntimeRoot(worktree)).toBe(main)
  })
})

describe("formatLearningsDigest", () => {
  test("a missing journal reads as no entries, not as a failure", () => {
    const file = join(scratch(), "learnings.jsonl")
    expect(formatLearningsDigest(file)).toBe(`learnings: ${file} (no entries)`)
  })

  test("summarizes terminal outcomes, recurring failure themes, time-to-green and conditions", () => {
    const dir = scratch()
    const file = journal(dir, [
      journalEntry({ kind: "goal_armed", ts: "2026-12-01T00:00:00.000Z", lesson: "armed" }),
      journalEntry({ ts: "2026-12-01T00:00:10.000Z", turn: 1 }),
      journalEntry({ ts: "2026-12-01T00:00:20.000Z", turn: 2 }),
      journalEntry({ ts: "2026-12-01T00:00:30.000Z", turn: 3 }),
      journalEntry({ ts: "2026-12-01T00:01:00.000Z", turn: 4, verdict: "met", reason: undefined }),
      journalEntry({ kind: "goal_terminal", ts: "2026-12-01T00:01:00.000Z", status: "achieved", lesson: "done" }),
    ])
    const text = formatLearningsDigest(file)
    expect(text).toContain(`learnings: ${file}`)
    expect(text).toContain("Outcome telemetry")
    expect(text).toContain("Terminal outcomes: achieved=1")
    expect(text).toContain("not_met=3")
    expect(text).toContain("(recurring)")
    expect(text).toContain("Time to green: median")
    expect(text).toContain("Recurring conditions")
  })

  test("a malformed line surfaces through onError while valid entries still summarize", () => {
    const dir = scratch()
    const file = join(dir, "learnings.jsonl")
    writeFileSync(file, `${JSON.stringify(journalEntry({}))}\n{not json\n`)
    const errors: unknown[] = []
    const text = formatLearningsDigest(file, (error) => errors.push(error))
    expect(errors).toHaveLength(1)
    expect(text).toContain("Outcome telemetry")
  })
})

describe("formatRuntimeReport", () => {
  test("empty runtime state still names the root and both sections", () => {
    const root = scratch()
    const paths = runtimePaths(root)
    const text = formatRuntimeReport({ runtimeRoot: root, diagnosticsDir: paths.diagnostics, learningsFile: paths.learnings })
    expect(text.split("\n")[0]).toBe(`runtime root: ${root}`)
    expect(text).toContain("artifacts: 0")
    expect(text).toContain(`learnings: ${paths.learnings} (no entries)`)
  })

  test("reads diagnostics and the journal from one resolved root", () => {
    const root = scratch()
    const paths = runtimePaths(root)
    mkdirSync(paths.diagnostics, { recursive: true })
    writeFileSync(join(paths.diagnostics, "one.json"), JSON.stringify(artifact()))
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    journal(join(root, ".goal-loop"), [journalEntry({ kind: "goal_terminal", status: "achieved" })])
    const text = formatRuntimeReport({ runtimeRoot: root, diagnosticsDir: paths.diagnostics, learningsFile: paths.learnings })
    expect(text).toContain("artifacts: 1")
    expect(text).toContain("Outcome telemetry")
    expect(text).toContain("achieved=1")
  })

  test("from a linked worktree the report sees the main checkout's runtime state", () => {
    const { main, worktree } = repoWithWorktree()
    const mainPaths = runtimePaths(main)
    mkdirSync(mainPaths.diagnostics, { recursive: true })
    writeFileSync(join(mainPaths.diagnostics, "one.json"), JSON.stringify(artifact()))
    mkdirSync(join(main, ".goal-loop"), { recursive: true })
    journal(join(main, ".goal-loop"), [journalEntry({ kind: "goal_terminal", status: "achieved" })])

    const root = resolveRuntimeRoot(worktree)
    const paths = runtimePaths(root)
    const text = formatRuntimeReport({ runtimeRoot: root, diagnosticsDir: paths.diagnostics, learningsFile: paths.learnings })
    expect(root).toBe(main)
    expect(text).toContain("artifacts: 1")
    expect(text).toContain("achieved=1")
  })
})

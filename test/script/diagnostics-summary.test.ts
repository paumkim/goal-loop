/**
 * Unit tests for the read-only diagnostics report. Importing the module has no side effects —
 * main() only runs under import.meta.main, so no filesystem scan happens on import.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { formatSummary, loadArtifacts, summarizeArtifacts } from "../../script/diag/diagnostics-summary.ts"

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "goal-diag-"))
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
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
    const text = formatSummary(summarizeArtifacts([]), "/repo/.term/goal-loop/diagnostics")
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

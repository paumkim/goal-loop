import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileResearchFinding, isNoResearchFindingReport, RESEARCH_FINDING_PREFIX } from "../../src/runtime/research-backlog.ts"

interface TestLedger extends Record<string, unknown> {
  items: Array<Record<string, unknown>>
}

const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-research-backlog-"))
  scratchDirs.push(dir)
  return dir
}

function baseFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "research-one",
    title: "Research title",
    finding: "Observed finding",
    improvement: "Suggested improvement",
    evidence: ["local evidence"],
    ...overrides,
  }
}

function marker(value: unknown): string {
  return `Research report prose\n${RESEARCH_FINDING_PREFIX}${JSON.stringify(value)}`
}

function backlogPath(root: string): string {
  return join(root, "docs", "improvement-backlog.json")
}

function readLedger(root: string): TestLedger {
  return JSON.parse(readFileSync(backlogPath(root), "utf8")) as TestLedger
}

describe("research finding intake", () => {
  test("requires exactly one line-start marker and valid JSON", () => {
    const root = scratch()
    const valid = JSON.stringify(baseFinding())

    expect(() => fileResearchFinding(root, "no marker")).toThrow(/exactly one/)
    expect(() => fileResearchFinding(root, `${RESEARCH_FINDING_PREFIX}${valid}\n${RESEARCH_FINDING_PREFIX}${valid}`)).toThrow(/exactly one/)
    expect(() => fileResearchFinding(root, ` ${RESEARCH_FINDING_PREFIX}${valid}`)).toThrow(/exactly one/)
    expect(() => fileResearchFinding(root, `${RESEARCH_FINDING_PREFIX}{not json`)).toThrow()
    expect(existsSync(backlogPath(root))).toBe(false)
  })

  test("recognizes only the exact no-finding sentinel as marker-less success", () => {
    expect(isNoResearchFindingReport("  No research finding.\n")).toBe(true)
    expect(isNoResearchFindingReport("Research complete; no finding.")).toBe(false)
    expect(isNoResearchFindingReport("No research finding")).toBe(false)
  })

  test("adds a complete item with fixed research provenance and defaults", () => {
    const root = scratch()
    const outcome = fileResearchFinding(root, marker(baseFinding()))

    expect(outcome).toEqual({ action: "added", id: "research-one" })
    expect(readLedger(root).items[0]).toMatchObject({
      id: "research-one",
      title: "Research title",
      category: "research",
      priority: 3,
      impact: "medium",
      risk: "low",
      status: "open",
      finding: "Observed finding",
      improvement: "Suggested improvement",
      evidence: ["local evidence"],
      dedupeKeys: ["research-one"],
      related: [],
      source: "research",
      reporter: "research-only",
    })
    expect(existsSync(`${backlogPath(root)}.tmp`)).toBe(false)
  })

  test("rejects attempts to supply provenance, status, or other unknown fields", () => {
    const root = scratch()
    for (const field of ["status", "source", "reporter", "category", "priority", "impact", "risk"]) {
      expect(() => fileResearchFinding(root, marker(baseFinding({ [field]: "forced" })))).toThrow(/unknown field/)
    }
    expect(existsSync(backlogPath(root))).toBe(false)
  })

  test("rejects malformed, unknown, and oversized fields without writing", () => {
    const root = scratch()
    const invalid: unknown[] = [
      null,
      [],
      { ...baseFinding(), unknown: true },
      { ...baseFinding(), id: "Not-A-Slug" },
      { ...baseFinding(), id: "a".repeat(81) },
      { ...baseFinding(), title: "x".repeat(161) },
      { ...baseFinding(), finding: "x".repeat(2001) },
      { ...baseFinding(), improvement: "x".repeat(2001) },
      { ...baseFinding(), evidence: [] },
      { ...baseFinding(), evidence: Array.from({ length: 21 }, () => "evidence") },
      { ...baseFinding(), evidence: [""] },
      { ...baseFinding(), evidence: ["x".repeat(501)] },
      { ...baseFinding(), dedupeKeys: Array.from({ length: 21 }, () => "key") },
      { ...baseFinding(), dedupeKeys: [""] },
      { ...baseFinding(), dedupeKeys: ["x".repeat(121)] },
      { ...baseFinding(), related: "not-an-array" },
      { ...baseFinding(), related: [""] },
    ]

    for (const invalidFinding of invalid) expect(() => fileResearchFinding(root, marker(invalidFinding))).toThrow()
    expect(existsSync(backlogPath(root))).toBe(false)
  })
})

describe("research backlog upsert", () => {
  test("adds, updates, and dedupes by normalized id or dedupe key", () => {
    const root = scratch()
    expect(fileResearchFinding(root, marker(baseFinding()))).toEqual({ action: "added", id: "research-one" })

    expect(fileResearchFinding(root, marker(baseFinding({ title: "Updated title" })))).toEqual({
      action: "updated",
      id: "research-one",
    })
    expect(readLedger(root).items).toHaveLength(1)
    expect(readLedger(root).items[0]?.title).toBe("Updated title")

    const byKey = fileResearchFinding(root, marker(baseFinding({ id: "research-two", dedupeKeys: ["Research One"], title: "By key" })))
    expect(byKey).toEqual({ action: "updated", id: "research-two" })
    expect(readLedger(root).items).toHaveLength(1)
    expect(readLedger(root).items[0]?.id).toBe("research-two")

    expect(fileResearchFinding(root, marker(baseFinding({ id: "research-three", dedupeKeys: ["other"] })))).toEqual({
      action: "added",
      id: "research-three",
    })
    expect(readLedger(root).items).toHaveLength(2)
  })

  test("skips a done match without reopening or modifying it", () => {
    const root = scratch()
    fileResearchFinding(root, marker(baseFinding({ id: "research-done" })))
    const path = backlogPath(root)
    const ledger = readLedger(root)
    ledger.items[0]!.status = "done"
    writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`)
    const before = readFileSync(path, "utf8")

    const outcome = fileResearchFinding(root, marker(baseFinding({ id: "new-id", dedupeKeys: ["Research Done"], title: "Reopen" })))
    expect(outcome).toEqual({ action: "skipped", id: "research-done" })
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  test("preserves a done match when several items share the incoming keys", () => {
    const root = scratch()
    const path = backlogPath(root)
    mkdirSync(join(root, "docs"), { recursive: true })
    const ledger = {
      version: 1,
      items: [
        { id: "research-one", status: "open" },
        { id: "research-done", status: "done", dedupeKeys: ["research-one"] },
      ],
    }
    writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`)
    const before = readFileSync(path, "utf8")

    expect(fileResearchFinding(root, marker(baseFinding()))).toEqual({ action: "skipped", id: "research-done" })
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  test("preserves malformed ledgers and invalid existing items", () => {
    const root = scratch()
    const path = backlogPath(root)
    mkdirSync(join(root, "docs"), { recursive: true })
    const invalidLedgers = [
      "{not json",
      JSON.stringify({ items: {} }),
      JSON.stringify({ items: [{ id: "missing-status" }] }),
      JSON.stringify({ items: [{ id: "bad-keys", status: "open", dedupeKeys: "not-an-array" }] }),
    ]

    for (const text of invalidLedgers) {
      writeFileSync(path, text)
      expect(() => fileResearchFinding(root, marker(baseFinding()))).toThrow()
      expect(readFileSync(path, "utf8")).toBe(text)
    }
  })

  test("refuses protected project roots before writing", () => {
    const root = scratch()
    const previousHome = process.env.HOME
    const previousOverride = process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    process.env.HOME = root
    delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    try {
      expect(() => fileResearchFinding(root, marker(baseFinding()))).toThrow(/protected root/)
      expect(existsSync(backlogPath(root))).toBe(false)
    } finally {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      if (previousOverride === undefined) delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
      else process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = previousOverride
    }
  })

  test("refuses a docs symlink that escapes the project", () => {
    const root = scratch()
    const outside = scratch()
    symlinkSync(outside, join(root, "docs"), "dir")

    expect(() => fileResearchFinding(root, marker(baseFinding()))).toThrow(/unsafe research backlog path/)
    expect(existsSync(join(outside, "improvement-backlog.json"))).toBe(false)
  })
})

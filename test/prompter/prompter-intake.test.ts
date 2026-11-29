import { describe, expect, test } from "bun:test"
import {
  appendCandidates,
  existingKeys,
  harvestLedger,
  normaliseCandidate,
  renderIntakeLine,
} from "../../src/prompter/intake.ts"
import { parseBacklog, selectNextTask, writeLineStatus } from "../../src/prompter/backlog.ts"
import type { TaskState } from "../../src/prompter/types.ts"

const sample = { key: "audit:p1", objective: "Fix the stale re-pull race", severity: "P1" as const, source: "script/diag/audit.ts" }

describe("prompter intake", () => {
  test("normalises usable candidates and drops unsafe ones", () => {
    expect(normaliseCandidate(sample)).toEqual(sample)
    expect(normaliseCandidate({ ...sample, objective: "a\nb  c" })).toEqual({ ...sample, objective: "a b c" })
    expect(normaliseCandidate({ ...sample, key: "bad key" })).toBeUndefined()
    expect(normaliseCandidate({ ...sample, source: "x -->" })).toBeUndefined()
    expect(normaliseCandidate({ ...sample, objective: "break --> out" })).toBeUndefined()
    expect(normaliseCandidate({ ...sample, severity: "P9" })).toBeUndefined()
  })

  test("the intake marker is stripped from the dispatched objective", () => {
    const text = `${renderIntakeLine(sample)}\n`
    const [line] = parseBacklog(text)
    expect(line?.objective).toBe(sample.objective)
    expect(line?.intake).toEqual({ key: sample.key, severity: "P1", source: sample.source })
    expect(existingKeys(text)).toEqual(new Set([sample.key]))
  })

  test("status rewrites keep the intake provenance", () => {
    const text = `${renderIntakeLine(sample)}\n`
    const line = parseBacklog(text)[0]!
    const marked = writeLineStatus(text, line, "in_review", line.id, false)
    const fresh = parseBacklog(marked)[0]!
    expect(fresh.intake).toEqual({ key: sample.key, severity: "P1", source: sample.source })
    expect(fresh.marker?.status).toBe("in_review")
    expect(fresh.objective).toBe(sample.objective)
  })

  test("append dedupes inside a batch and against the existing backlog", () => {
    const base = "- [ ] human task\n"
    const result = appendCandidates(base, [sample, sample, { ...sample, key: "audit:p2", severity: "P2" }])
    expect(result.added).toEqual([sample.key, "audit:p2"])
    expect(result.skipped).toEqual([sample.key])
    expect(result.text.match(/prompter-intake/g)?.length).toBe(2)

    const again = appendCandidates(result.text, [sample])
    expect(again.added).toEqual([])
    expect(again.skipped).toEqual([sample.key])
    expect(again.text).toBe(result.text)
  })

  test("harvest maps open ledger items to ranked candidates", () => {
    const ledger = JSON.stringify({ items: [
      { status: "open", id: "one", title: "First", priority: 1, finding: "evidence line", improvement: "do the fix" },
      { status: "open", id: "two", title: "Second", priority: 3, improvement: "later" },
      { status: "open", id: "low", title: "Low", priority: 4, improvement: "someday" },
      { status: "done", id: "old", title: "Already landed", priority: 1 },
    ] })
    const rows = harvestLedger(ledger)
    expect(rows.length).toBe(3)
    expect(rows[0]?.key).toBe("ledger:one")
    expect(rows[0]?.severity).toBe("P1")
    expect(rows[0]?.objective).toContain("evidence line")
    expect(rows[0]?.source).toBe("docs/improvement-backlog.json#one")
    expect(rows[1]?.severity).toBe("P3")
    expect(rows[2]?.severity).toBe("P4")
    expect(() => harvestLedger("not json")).toThrow("invalid improvement ledger JSON")
    expect(() => harvestLedger(JSON.stringify({ items: {} }))).toThrow("no items array")
  })

  test("long ledger detail is elided at a word boundary, never mid-token", () => {
    const rows = harvestLedger(JSON.stringify({ items: [{
      status: "open", id: "long", title: "Long item", priority: 2,
      finding: "context ".repeat(60), improvement: "the concrete fix lands here",
    }] }))
    const objective = rows[0]?.objective ?? ""
    expect(objective.endsWith("…")).toBe(true)
    expect(objective).toMatch(/context…$/)
    expect(objective.length).toBeLessThan(420)
  })

  test("selection prefers P1 evidence over an older hand-written task", () => {
    const text = `- [ ] hand written\n${renderIntakeLine(sample)}\n${renderIntakeLine({ ...sample, key: "audit:p3", severity: "P3" })}\n`
    const lines = parseBacklog(text)
    const states = new Map<string, TaskState>()
    expect(selectNextTask(lines, states)?.objective).toBe(sample.objective)
    expect(lines.map((l) => l.intake?.severity ?? "none")).toEqual(["none", "P1", "P3"])

    const lowRanked = `- [ ] hand written\n${renderIntakeLine({ ...sample, key: "audit:p4", severity: "P4" })}\n`
    expect(selectNextTask(parseBacklog(lowRanked), states)?.objective).toBe("hand written")

    const liveP1 = { ...sample, key: "audit:p2", severity: "P2" as const, objective: "second priority fix" }
    const withLive = `- [ ] hand written\n${renderIntakeLine(sample)}\n${renderIntakeLine(liveP1)}\n`
    const linesWithLive = parseBacklog(withLive)
    const liveStates = new Map<string, TaskState>([[linesWithLive[1]!.id, { id: linesWithLive[1]!.id, status: "in_review" } as TaskState]])
    expect(selectNextTask(linesWithLive, liveStates)?.objective).toBe(liveP1.objective)
  })
})

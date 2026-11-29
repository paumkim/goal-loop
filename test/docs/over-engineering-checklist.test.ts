/**
 * Checklist closure guard.
 *
 * The over-engineering checklist is a record, not a promise: every finding line must end in a
 * terminal disposition, no bullet may still say "open", and the iteration 5/6 handoffs must stay
 * in the file. Counts are printed so running this suite produces the evidence itself.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const checklist = readFileSync(join(ROOT, "docs", "audits", "over-engineering-checklist.md"), "utf8")
const lines = checklist.split("\n")

const TERMINAL_DISPOSITIONS = new Set([
  "fixed in iteration 5 (see disposition)",
  "resolved in iteration 5 (see disposition)",
  "fixed in iteration 6 (see iteration 6 section)",
  "intentionally retained by design (see iteration 5 disposition)",
])
const UNRESOLVED = /^(open|needs\s+confirmation|unresolved|blocked|pending)\b/i

/** Only finding bullets carry a status; prose such as "Every `Status: open` line..." is ignored. */
const findingLines = lines.filter((line) => line.startsWith("- ") && /Status:/.test(line))
const statusOf = (line: string): string =>
  (/Status:\s*(.*)$/.exec(line)?.[1] ?? "").trim().replace(/\.$/, "").trim()
const unresolvedLines = findingLines.filter((line) => UNRESOLVED.test(statusOf(line)))
const unknownLines = findingLines.filter((line) => !TERMINAL_DISPOSITIONS.has(statusOf(line)))
const allowListedCount = findingLines.length - unknownLines.length

const iterationSection = (number: number): string => {
  const start = lines.findIndex((line) => line.startsWith(`## Iteration ${number}`))
  expect(start).toBeGreaterThanOrEqual(0)
  const rest = start >= 0 ? lines.slice(start + 1) : []
  const next = rest.findIndex((line) => /^## /.test(line))
  return (next >= 0 ? rest.slice(0, next) : rest).join("\n")
}

describe("over-engineering checklist closure", () => {
  test("at least 90 finding lines carry a terminal status", () => {
    console.log(
      `checklist closure counts: findings_with_status=${findingLines.length} unresolved=${unresolvedLines.length} allow_listed_dispositions=${allowListedCount}`,
    )
    expect(findingLines.length).toBeGreaterThanOrEqual(90)
    expect(findingLines.length).toBe(allowListedCount)
  })

  test("no finding line is still unresolved", () => {
    expect(unresolvedLines).toEqual([])
  })

  test("every finding status is an allow-listed terminal disposition", () => {
    const used = [...new Set(findingLines.map(statusOf))]
      .sort()
      .map((status) => `${status}=${findingLines.filter((line) => statusOf(line) === status).length}`)
    console.log(`terminal dispositions: ${used.join(" | ")}`)
    expect(unknownLines.map(statusOf)).toEqual([])
  })

  test("iteration 5 and 6 sections retain their handoffs", () => {
    for (const number of [5, 6]) {
      const section = iterationSection(number)
      expect(section).toMatch(new RegExp(`^### Handoff \\(iteration ${number}\\)`, "m"))
      const handoff = section.split(`### Handoff (iteration ${number})`)[1] ?? ""
      expect(handoff.trim().length).toBeGreaterThan(0)
    }
  })
})

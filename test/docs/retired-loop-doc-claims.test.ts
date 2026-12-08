/**
 * The published current docs must not present retired judge-driven-loop names as live config or
 * behavior. Historical mentions are allowed only in docs/changelog.html and specs/archive/workstreams.md,
 * which are deliberately outside this scan. SPEC.md is read only through its "current behavior" region
 * (before the acceptance criteria); its later workstream log is historical by design.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const spec = read("SPEC.md")
const specCurrent = spec.split("## Acceptance criteria")[0] ?? ""

const CURRENT_DOCS: Readonly<Record<string, string>> = {
  "README.md": read("README.md"),
  "docs/config.html": read("docs/config.html"),
  "docs/install.html": read("docs/install.html"),
  "docs/runtime.html": read("docs/runtime.html"),
  "SPEC.md (current region)": specCurrent,
}

const RETIRED_CLAIMS = [
  "(term)",
  "compactOnLoopIteration",
  "maxLoopSummaryTokens",
  "LOOP_COMPLETE",
  "loop-planner",
  "OPENCODE_GOAL_COMPACT_ON_LOOP_ITERATION",
] as const

describe("retired loop claims absent from current docs", () => {
  test("the scan is non-vacuous: every current doc has body text and SPEC is cut before its history", () => {
    for (const [name, text] of Object.entries(CURRENT_DOCS)) {
      expect(text.length, `${name} must be readable`).toBeGreaterThan(200)
    }
    expect(specCurrent.length).toBeLessThan(spec.length)
    expect(spec).toContain("## Acceptance criteria")
  })

  test("no current doc presents a retired config key, sentinel or planner as live behavior", () => {
    for (const [name, text] of Object.entries(CURRENT_DOCS)) {
      for (const claim of RETIRED_CLAIMS) {
        expect(text.includes(claim), `${name} still presents ${claim}`).toBe(false)
      }
    }
  })

  test("the surviving loop surface is still documented", () => {
    expect(CURRENT_DOCS["README.md"]).toContain("queue-driven loop")
    expect(CURRENT_DOCS["README.md"]).toContain("maxLoops")
    expect(CURRENT_DOCS["docs/config.html"]).toContain("<code>maxLoops</code>")
    expect(CURRENT_DOCS["docs/install.html"]).toContain("maxLoops")
    expect(CURRENT_DOCS["SPEC.md (current region)"]).toContain("/goal")
  })
})

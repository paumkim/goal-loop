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

// The same rule for the startup scaffold: the published pages must not present the retired
// marker-gated coordinator seeding or the runtime-only non-git setup as live. The shipped
// behavior is pinned by test/coordinator/bootstrap.test.ts (every git repo gets the
// coordinator backbone; a non-git directory gets the docs blueprint plus runtime dirs).
const SCAFFOLD_DOCS: Readonly<Record<string, string>> = {
  "docs/core.html": read("docs/core.html"),
  "docs/index.html": read("docs/index.html"),
  "docs/install.html": read("docs/install.html"),
}

const RETIRED_SCAFFOLD_CLAIMS = [
  "already carry a coordinator marker",
  "never converts it into a coordinator repo",
  "degrades to runtime-only setup",
] as const

describe("retired startup-scaffold claims absent from current docs", () => {
  test("the scaffold scan is non-vacuous: every current doc is readable", () => {
    for (const [name, text] of Object.entries(SCAFFOLD_DOCS)) {
      expect(text.length, `${name} must be readable`).toBeGreaterThan(200)
    }
  })

  test("no current doc presents the retired marker-gated or runtime-only scaffold", () => {
    for (const [name, text] of Object.entries(SCAFFOLD_DOCS)) {
      for (const claim of RETIRED_SCAFFOLD_CLAIMS) {
        expect(text.includes(claim), `${name} still presents "${claim}"`).toBe(false)
      }
    }
  })

  test("the shipped scaffold is still described", () => {
    expect(SCAFFOLD_DOCS["docs/core.html"]).toContain("in every repo")
    expect(SCAFFOLD_DOCS["docs/index.html"]).toContain("in every repo")
    expect(SCAFFOLD_DOCS["docs/install.html"]).toContain("same docs blueprint")
  })
})

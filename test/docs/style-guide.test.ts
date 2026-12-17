/**
 * The style guide, the editor defaults and the PR/commit conventions are habits
 * adopted from anomalyco/opencode. Pin them so they are not silently dropped:
 * a doc that describes a rule is only useful while it stays true.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")
describe("style-guide habits", () => {
  test("CONVENTIONS.md carries the style-guide and change-hygiene sections", () => {
    const conventions = read("CONVENTIONS.md")
    expect(conventions).toContain("## Style guide")
    expect(conventions).toContain("## Change hygiene")
    for (const habit of [
      "one job per function",
      "happy path",
      "early returns",
      "Validate at the boundary",
      "No aliased imports",
      "Comments explain why",
      "Rename when a name needs a comment",
    ]) {
      expect(conventions).toContain(habit)
    }
  })
  test(".editorconfig pins the tree's whitespace and newline rules", () => {
    const editorconfig = read(".editorconfig")
    for (const rule of [
      "root = true",
      "charset = utf-8",
      "end_of_line = lf",
      "insert_final_newline = true",
      "indent_style = space",
      "indent_size = 2",
      "trim_trailing_whitespace = false",
    ]) {
      expect(editorconfig).toContain(rule)
    }
  })
  test("CONTRIBUTING.md documents the conventional commit format", () => {
    const contributing = read("CONTRIBUTING.md")
    expect(contributing).toContain("type(scope): summary")
    for (const type of ["feat", "fix", "docs", "chore", "refactor", "test"]) {
      expect(contributing).toContain(`\`${type}\``)
    }
  })
  test("the pull-request template keeps the required sections", () => {
    const template = read(".github/pull_request_template.md")
    for (const heading of [
      "## Summary",
      "## Type of change",
      "## What does this PR do?",
      "## How did you verify it?",
      "## Checklist",
    ]) {
      expect(template).toContain(heading)
    }
  })
})

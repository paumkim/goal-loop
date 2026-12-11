/**
 * The naming declaration is the authority map for the evaluator vocabulary: every identifier it
 * lists as live must be a name the code actually carries. `pluginEvaluatorIDs` belonged to the
 * legacy fresh-session routing removed in 0c2c18e0 and no `src/` or `test/` file contains it; its
 * role is covered by `evaluatorChildren`. This suite reads SPEC.md only (docs as data), never
 * `src/` as text, so it pins the declaration itself rather than the sources it names.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const spec = readFileSync(join(ROOT, "SPEC.md"), "utf8")
const naming = /<!-- naming:start -->([\s\S]*?)<!-- naming:end -->/.exec(spec)?.[1] ?? ""
const internalClause = /Internal identifiers follow the\s+agent:([^;]+);/.exec(naming)?.[1] ?? ""
const identifiers = [...internalClause.matchAll(/`([^`]+)`/g)].map((match) => match[1])

describe("SPEC naming declaration", () => {
  test("the naming block is present and its internal-identifier clause is parseable", () => {
    expect(naming).not.toBe("")
    expect(identifiers.length).toBeGreaterThan(0)
  })

  test("the internal-identifier list names only live identifiers", () => {
    expect(identifiers).toEqual(["evaluatorChildren", "spawnEvaluator", "evaluatorGenerate", "asEvaluatorError"])
    expect(naming).not.toContain("pluginEvaluatorIDs")
  })
})

/**
 * Doc citations must name the code that actually defines the thing they cite.
 * Three current-behavior claims had drifted from the tree:
 *   1. SPEC.md's acceptance criteria cited `CLEAR_ALIASES` at
 *      `src/core/foundation/types.ts`, which never mentions it; the set lives in
 *      `src/core/parse/goal.ts`.
 *   2. The coordinator README's doctor row promised the stale-lease recovery
 *      commands as `release` + `claim <slug> --force`; `doctor` prints
 *      `release` + `pickup <slug> --agent <you>` (the reclaim path that keeps
 *      the lease's recorded paths).
 *   3. docs/harness-providers.md named a bare `<!-- goal-loop:harness -->`
 *      marker; install merges between the `:start` / `:end` pair.
 * The code side is imported, never read as text: the doc side is the subject.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { CLEAR_ALIASES } from "../../src/core/parse/goal.ts"
import { BLOCK_END, BLOCK_START } from "../../packages/harness/src/install.ts"

const ROOT = join(import.meta.dir, "..", "..")
const docText = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("doc citations name the defining code", () => {
  test("SPEC.md cites CLEAR_ALIASES where it is defined", () => {
    const line = docText("SPEC.md").split(/\r?\n/).find((candidate) => candidate.includes("`CLEAR_ALIASES`")) ?? ""
    expect(line).toContain("src/core/parse/goal.ts")
    expect(line).not.toContain("src/core/foundation/types.ts")
    expect([...CLEAR_ALIASES].sort()).toEqual(["cancel", "clear", "none", "off", "reset", "stop"])
  })

  test("coordinator README's doctor row names the recovery command the doctor prints", () => {
    const readme = docText("packages/coordinator/README.md")
    const doctorLine = readme.split(/\r?\n/).find((line) => line.startsWith("status --json:")) ?? ""
    expect(doctorLine).toContain("coordinator pickup <slug> --agent <you>")
    expect(doctorLine).not.toContain("coordinator claim <slug> --force")
    expect(docText("packages/coordinator/bin/coordinator")).toContain('reclaim="coordinator pickup $slug --agent <you>"')
  })

  test("harness-providers doc names the marker pair install actually writes", () => {
    expect(BLOCK_START).toBe("<!-- goal-loop:harness:start -->")
    expect(BLOCK_END).toBe("<!-- goal-loop:harness:end -->")
    const doc = docText("docs/harness-providers.md")
    expect(doc).toContain(BLOCK_START)
    expect(doc).toContain(BLOCK_END)
    expect(doc).not.toContain("`<!-- goal-loop:harness -->` markers")
  })
})

/**
 * The hand-written README maps stay the entry points after the generated
 * per-folder indexes were cut (audit-cuts): STRUCTURE.md states the new
 * mandate and each kept map still describes its area.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("hand-written README maps", () => {
  test("STRUCTURE.md carries the no-generated-indexes mandate and names the kept maps", () => {
    const structure = read("STRUCTURE.md")
    expect(structure).toContain("carry no generated per-folder `README.md` indexes")
    expect(structure).toContain("[src/core/README.md](src/core/README.md)")
  })

  test("src/core and src/agents maps exist and describe their folders", () => {
    expect(existsSync(join(ROOT, "src/core/README.md"))).toBe(true)
    expect(read("src/core/README.md")).toContain("Learning log, outcome telemetry")
    expect(existsSync(join(ROOT, "src/agents/README.md"))).toBe(true)
    expect(read("src/agents/README.md")).toContain("registerAgents(ctx)")
  })

  test("docs and specs maps exist", () => {
    expect(read("docs/README.md")).toContain("`parallel-work.md`")
    const specs = read("specs/README.md")
    expect(specs.length).toBeGreaterThan(200)
    expect(specs).toContain("| Decisions and their rationale | `docs/adr/` |")
    expect(specs).not.toContain("not yet created; interim owner is the `SPEC.md` workstream notes")
  })
})

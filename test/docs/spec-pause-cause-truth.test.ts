/**
 * SPEC.md is the live spec, so its prose must name every machine-readable
 * pause cause the code can set, and the per-slug region must stay free of
 * malformed anchor openers that no parser or reader should have to tolerate.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("SPEC pauseCause truth", () => {
  test("the pauseCause parenthetical names every PauseCause the type declares", () => {
    const types = read("src/core/foundation/types.ts")
    const union = /export type PauseCause = ([^\n]+)/.exec(types)?.[1] ?? ""
    const causes = [...union.matchAll(/"([a-z_]+)"/g)].map((match) => match[1])
    expect(causes.length).toBeGreaterThanOrEqual(3)
    const spec = read("SPEC.md")
    const parenthetical = /`pauseCause` \(([^)]*)\)/.exec(spec)?.[1] ?? ""
    for (const cause of causes) expect(parenthetical).toContain(`\`${cause}\``)
  })

  test("the per-slug region carries no malformed anchor opener", () => {
    expect(read("SPEC.md")).not.toContain("<!-- workstream:<!--")
  })
})

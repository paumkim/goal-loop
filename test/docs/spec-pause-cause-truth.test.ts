/**
 * SPEC.md is the live spec, so its prose must name every machine-readable
 * pause cause the code can set, and the per-slug region must stay free of
 * malformed anchor openers that no parser or reader should have to tolerate.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { PauseCause } from "../../src/core/foundation/types.ts"

const ROOT = join(import.meta.dir, "..", "..")

/**
 * The erased `PauseCause` union at runtime. `satisfies` rejects an entry the
 * type does not declare, and the `Exclude` check below fails typecheck when the
 * union grows without this list.
 */
const CAUSES = ["cap", "stall", "user", "repeated_failure", "usage_limit"] as const satisfies readonly PauseCause[]
type UnlistedCause = Exclude<PauseCause, (typeof CAUSES)[number]>
const exhaustive: UnlistedCause extends never ? true : never = true

describe("SPEC pauseCause truth", () => {
  test("the pauseCause parenthetical names every PauseCause the type declares", () => {
    expect(exhaustive).toBe(true)
    const spec = readFileSync(join(ROOT, "SPEC.md"), "utf8")
    const parenthetical = /`pauseCause` \(([^)]*)\)/.exec(spec)?.[1] ?? ""
    for (const cause of CAUSES) expect(parenthetical).toContain(`\`${cause}\``)
  })

  test("the per-slug region carries no malformed anchor opener", () => {
    expect(readFileSync(join(ROOT, "SPEC.md"), "utf8")).not.toContain("<!-- workstream:<!--")
  })
})

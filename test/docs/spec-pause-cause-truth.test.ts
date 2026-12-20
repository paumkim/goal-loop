/**
 * SPEC.md is the live spec, so its current-behavior region must not present
 * the retired goal pause machine as current. The pause vocabulary survives
 * only in the historical per-slug workstream log and its archive, which are
 * kept verbatim; the per-slug region must also stay free of malformed anchor
 * openers that no parser or reader should have to tolerate.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const spec = readFileSync(join(ROOT, "SPEC.md"), "utf8")
const archive = readFileSync(join(ROOT, "specs", "archive", "workstreams.md"), "utf8")
const historical = `${spec}\n${archive}`
const current = spec.split("\n## Acceptance criteria")[0] ?? ""

describe("SPEC pause-cause truth", () => {
  test("the current-behavior region does not present pauseCause as live", () => {
    expect(current.length).toBeGreaterThan(200)
    expect(current).not.toContain("pauseCause")
  })

  test("the historical log and archive keep the retired vocabulary (the absence above is not vacuous)", () => {
    expect(spec.length).toBeGreaterThan(current.length)
    expect(historical).toContain("pauseCause")
  })

  test("the per-slug region carries no malformed anchor opener", () => {
    expect(spec).not.toContain("<!-- workstream:<!--")
  })
})

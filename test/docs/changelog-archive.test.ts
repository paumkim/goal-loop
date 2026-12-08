/**
 * The live changelog keeps the newest behavior-change notes; older ones move to the archive so the
 * page every agent reads stays small. The count is a ratchet: when it trips, archive again with
 * `KEEP = 40` instead of raising the limit.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { CHANGELOG_ARCHIVE_THRESHOLD, CHANGELOG_KEEP } from "../../script/gate/docs-auto.ts"

const ROOT = join(import.meta.dir, "..", "..")
const LIVE = readFileSync(join(ROOT, "docs/changelog.html"), "utf8")
const ARCHIVE = readFileSync(join(ROOT, "specs/archive/changelog-behavior-changes.html"), "utf8")

const notes = (text: string): string[] =>
  text.split("\n").filter((line) => line.startsWith("<!-- behavior-change:"))

// Older notes were written as `behavior-change:slug` without the space; both name the note.
const slugOf = (line: string): string => line.match(/behavior-change:\s*(\S+)/)?.[1] ?? ""

describe("changelog behavior-change archive", () => {
  test("the live page stays under the archival threshold", () => {
    expect(notes(LIVE).length).toBeLessThanOrEqual(CHANGELOG_ARCHIVE_THRESHOLD)
  })

  test("the live page keeps the rotation floor: a rotation archives down to KEEP, never everything", () => {
    // The ratchet above only bounds the top. KEEP is the rotation point, so an over-eager
    // archive pass that moved every note would still pass it; this pins the lower bound.
    expect(notes(LIVE).length).toBeGreaterThanOrEqual(CHANGELOG_KEEP)
  })

  test("the archive holds only named notes and no slug lives in both files", () => {
    const archived = notes(ARCHIVE)
    expect(archived.length).toBeGreaterThan(0)
    expect(archived.filter((line) => slugOf(line).length === 0)).toEqual([])
    const live = new Set(notes(LIVE).map(slugOf))
    expect(archived.map(slugOf).filter((slug) => live.has(slug))).toEqual([])
  })
})

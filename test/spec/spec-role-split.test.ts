/**
 * SPEC role-split guard.
 *
 * `SPEC.md` is the live spec: intro, acceptance criteria, current-behavior items, the `spec-check`
 * marker, the frozen Appendix A, verification notes, and a rolling "Recent workstreams" section. The
 * historical workstream log lives verbatim in `specs/archive/workstreams.md` behind a slug index. This test keeps
 * that split from regressing: SPEC.md stays small, the live-spec anchors stay put, and no workstream
 * heading may live in both files (or be listed twice in one file).
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { SPEC_ARCHIVE_KEEP, SPEC_ARCHIVE_THRESHOLD, SPEC_MAX_LINES } from "../../script/diag/spec-anchors.ts"

const ROOT = join(import.meta.dir, "..", "..")
const spec = readFileSync(join(ROOT, "SPEC.md"), "utf8")
const archive = readFileSync(join(ROOT, "specs", "archive", "workstreams.md"), "utf8")

/** Every workstream heading, regardless of numbering style (Roman, unnumbered, or `Workstream:`). */
const workstreamHeadings = (text: string): string[] =>
  text.split("\n").filter((line) => /^## Workstream(?:\s|:)/.test(line)).map((line) => line.trim())

describe("SPEC role split", () => {
  test("SPEC.md stays a compact live spec (<= 2070 lines)", () => {
    expect(spec.split("\n").length).toBeLessThanOrEqual(2070)
    // The auto-archive in spec-anchors/docs-auto must enforce this same cap, not a drifted copy.
    expect(SPEC_MAX_LINES).toBe(2070)
  })

  test("the archive ratchet keeps SPEC.md off the cap (1900 trigger, 1750 keep)", () => {
    // The cap above is the cliff; the ratchet is what keeps a landed SPEC from riding
    // at 2067/2070 until a lease fails the cap and rotates by hand. docs-auto runs it
    // on every merge and spec-anchors ensure/append locally, so the live file must
    // already sit at or under the trigger.
    expect(SPEC_ARCHIVE_KEEP).toBe(1750)
    expect(SPEC_ARCHIVE_THRESHOLD).toBe(1900)
    expect(SPEC_ARCHIVE_KEEP).toBeLessThan(SPEC_ARCHIVE_THRESHOLD)
    expect(SPEC_ARCHIVE_THRESHOLD).toBeLessThan(SPEC_MAX_LINES)
    expect(spec.split("\n").length).toBeLessThanOrEqual(SPEC_ARCHIVE_THRESHOLD)
  })

  test("the live-spec anchors stay in SPEC.md", () => {
    // Counts are computed at gate time, not stored in a marker. The append-only per-slug region
    // replaces the marker as the machine-readable structure this guard pins.
    // Prose may mention the old marker syntax; an actual numeric marker line must not exist.
    expect(spec).not.toMatch(/^<!--\s*spec-check files=\d+ tests=\d+\s*-->/m)
    expect(spec).toContain("<!-- per-slug-workstreams:start -->")
    expect(spec).toContain("<!-- per-slug-workstreams:end -->")
    expect(spec).toMatch(/<!-- workstream:[A-Za-z0-9._-]+:start -->/)
    expect(spec).toContain("## Acceptance criteria")
    expect(spec).toContain("## Appendix A")
    expect(spec).toContain("## Recent workstreams")
    // The glyph pins read everything before this heading; keep the intro ahead of it.
    expect(spec.split("\n## Acceptance criteria")[0]!).toContain("◦ ○ ◎ ○")
    // "Short" recent section: keep it a rolling window, not a second archive.
    const recent = spec.split("\n## Recent workstreams")[1]?.split("\n## Historical workstreams")[0] ?? ""
    const recentCount = recent.split("\n").filter((line) => /^## Workstream(?:\s|:)/.test(line)).length
    expect(recentCount).toBeGreaterThan(0)
    expect(recentCount).toBeLessThanOrEqual(15)
  })

  test("SPEC.md points readers at the historical archive", () => {
    expect(spec).toContain("SPEC-workstreams.md")
  })

  test("every workstream heading exists in exactly one of the two files", () => {
    const inSpec = workstreamHeadings(spec)
    const inArchive = workstreamHeadings(archive)
    expect(inSpec.length).toBeGreaterThan(0)
    expect(inArchive.length).toBeGreaterThan(0)
    // Pin the total so a heading silently deleted from both files cannot pass the disjointness check.
    expect(inSpec.length + inArchive.length).toBeGreaterThanOrEqual(370)
    const duplicates = inSpec.filter((heading) => inArchive.includes(heading))
    expect(duplicates).toEqual([])
    expect(new Set(inSpec).size).toBe(inSpec.length)
    expect(new Set(inArchive).size).toBe(inArchive.length)
  })

  test("Workstream K's iteration rail is annotated superseded, and its pointer names live code", () => {
    // The rail/bar/now-row/fold surface of Workstreams K–O was removed with the loop state machine,
    // but the historical items stay verbatim — the dated note at the head of K is what keeps a reader
    // from taking §52's fold row (and §§53–73's rail items) as current behavior.
    const kBlock = spec.split("## Workstream K —")[1]?.split("## Workstream L —")[0] ?? ""
    expect(kBlock).toContain("superseded and removed with the loop state machine")
    expect(kBlock).toContain("older-iterations fold")
    // The note must name what replaced the rail, so the annotation points at live code, not a void.
    // It once named `src/tui/history/index.tsx`, which the goal HUD later deleted; every src path
    // the note cites must exist, so a stale pointer fails here instead of reading as current.
    const note = (kBlock.split("Note (2026-12-10):")[1] ?? "").split("\n\n")[0] ?? ""
    const cited = [...note.matchAll(/`(src\/[^`]+\.[a-z]+)`/g)].map((match) => match[1]!)
    expect(cited.length).toBeGreaterThan(0)
    for (const path of cited) expect(existsSync(join(ROOT, path))).toBe(true)
    expect(note).toContain("composer stripe")
  })

  test("the archive index has one row and one unique slug per archived workstream", () => {
    const indexText = archive.split("\n## Workstream")[0]!
    const rows = indexText.split("\n").filter((line) => /^\| .* \| `[^`]+` \| /.test(line))
    expect(rows.length).toBe(workstreamHeadings(archive).length)
    const slugs = rows.map((row) => /`([^`]+)`/.exec(row)?.[1] ?? "")
    expect(slugs.every((slug) => slug.length > 0)).toBe(true)
    // The slug is the stable key (workstream numbers are contested); duplicates make it useless.
    expect(new Set(slugs).size).toBe(slugs.length)
  })
})

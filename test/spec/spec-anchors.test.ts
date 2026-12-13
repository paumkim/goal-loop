/** Unit tests for the pure helpers behind the append-only per-slug SPEC.md anchors. */
import { describe, expect, test } from "bun:test"
import {
  REGION_END,
  REGION_START,
  SPEC_ARCHIVE_KEEP,
  SPEC_ARCHIVE_THRESHOLD,
  SPEC_MAX_LINES,
  appendAnchor,
  archiveOldestBlocks,
  ensureAnchor,
  indexAnchors,
  listAnchors,
  specLineCount,
  validateAnchors,
} from "../../script/diag/spec-anchors.ts"

const base = (blocks = "") => `# SPEC\n\n${REGION_START}\n${blocks}${REGION_END}\n\n## Historical workstreams\n`

describe("ensureAnchor", () => {
  test("inserts a balanced empty anchor just before the region end", () => {
    const spec = base()
    const next = ensureAnchor(spec, "my-slug")
    expect(next).toContain("<!-- workstream:my-slug:start --><!-- workstream:my-slug:end -->")
    expect(next.indexOf("my-slug")).toBeLessThan(next.indexOf(REGION_END))
  })

  test("adds zero lines: an empty anchor must not spend against the SPEC cap", () => {
    const spec = ensureAnchor(base(), "a")
    expect(specLineCount(ensureAnchor(spec, "b"))).toBe(specLineCount(spec))
    expect(specLineCount(ensureAnchor(base(), "my-slug"))).toBe(specLineCount(base()))
  })

  test("is idempotent", () => {
    const once = ensureAnchor(base(), "my-slug")
    expect(ensureAnchor(once, "my-slug")).toBe(once)
  })

  test("two different slugs get two distinct blocks", () => {
    const spec = ensureAnchor(ensureAnchor(base(), "a"), "b")
    expect(listAnchors(spec)).toEqual(["a", "b"])
    expect(validateAnchors(spec)).toEqual([])
  })

  test("refuses an invalid slug and a missing region", () => {
    expect(() => ensureAnchor(base(), "bad slug")).toThrow(/invalid slug/)
    expect(() => ensureAnchor("# no region\n", "x")).toThrow(/region/)
  })
})

describe("appendAnchor", () => {
  test("rewrites only the target block and leaves other slugs untouched", () => {
    const spec = ensureAnchor(ensureAnchor(base(), "a"), "b")
    const next = appendAnchor(spec, "a", "### a prose\nline two")
    expect(next).toContain("<!-- workstream:a:start -->\n\n### a prose\nline two\n<!-- workstream:a:end -->")
    expect(next).toContain("<!-- workstream:b:start --><!-- workstream:b:end -->")
    expect(validateAnchors(next)).toEqual([])
  })

  test("keeps single-line prose inline at zero added lines", () => {
    const spec = ensureAnchor(base(), "a")
    const next = appendAnchor(spec, "a", "one line of prose")
    expect(next).toContain("<!-- workstream:a:start -->one line of prose<!-- workstream:a:end -->")
    expect(specLineCount(next)).toBe(specLineCount(spec))
    expect(validateAnchors(next)).toEqual([])
  })

  test("is idempotent for the same content", () => {
    const spec = appendAnchor(ensureAnchor(base(), "a"), "a", "same")
    expect(appendAnchor(spec, "a", "same")).toBe(spec)
  })

  test("throws when the slug has no anchor", () => {
    expect(() => appendAnchor(base(), "ghost", "x")).toThrow(/no anchor/)
  })

  test("refuses an identical marker pair outside the writable region", () => {
    const spec = `# SPEC\n<!-- workstream:rogue:start -->\n<!-- workstream:rogue:end -->\n${REGION_START}\n${REGION_END}\n`
    expect(() => appendAnchor(spec, "rogue", "outside")).toThrow(/no anchor/)
  })

  test("refuses an invalid slug and a missing or inverted region", () => {
    expect(() => appendAnchor(base(), "bad slug", "x")).toThrow(/invalid slug/)
    expect(() => appendAnchor("# no region\n", "a", "x")).toThrow(/region/)
    const inverted = `# SPEC\n${REGION_END}\n${REGION_START}\n`
    expect(() => appendAnchor(inverted, "a", "x")).toThrow(/region/)
  })
})

describe("archiveOldestBlocks", () => {
  // Document order: old (whole lines), packed+empty+new-start sharing one line, new.
  const fixture = () =>
    `${REGION_START}\n` +
    `<!-- workstream:old:start -->\nold prose\n<!-- workstream:old:end -->\n` +
    `<!-- workstream:packed:start -->packed prose<!-- workstream:packed:end -->` +
    `<!-- workstream:empty:start --><!-- workstream:empty:end -->` +
    `<!-- workstream:new:start -->\nnew prose\n<!-- workstream:new:end -->\n` +
    `${REGION_END}\n`

  test("moves the oldest non-empty block verbatim until the spec is under the cap", () => {
    const spec = fixture()
    const maxLines = specLineCount(spec) - 2
    const out = archiveOldestBlocks(spec, "# Archive\n", { maxLines })
    expect(out.archivedSlugs).toEqual(["old"])
    expect(specLineCount(out.spec)).toBeLessThanOrEqual(maxLines)
    expect(out.spec).not.toContain("old prose")
    expect(out.archive).toContain("<!-- workstream:old:start -->\nold prose\n<!-- workstream:old:end -->")
    // Younger blocks (packed inline, empty, newest) stay put.
    expect(out.spec).toContain("packed prose")
    expect(out.spec).toContain("<!-- workstream:empty:start --><!-- workstream:empty:end -->")
    expect(out.spec).toContain("new prose")
    expect(validateAnchors(out.spec)).toEqual([])
  })

  test("is idempotent once under the cap", () => {
    const spec = fixture()
    const maxLines = specLineCount(spec) - 2
    const once = archiveOldestBlocks(spec, "# Archive\n", { maxLines })
    const twice = archiveOldestBlocks(once.spec, once.archive, { maxLines })
    expect(twice.spec).toBe(once.spec)
    expect(twice.archive).toBe(once.archive)
    expect(twice.archivedSlugs).toEqual([])
  })

  test("never moves the protected slug, even when it is not the newest", () => {
    const spec = fixture()
    // Packed removal reclaims no line; evicting packed + new (-2) is what gets under -2.
    const maxLines = specLineCount(spec) - 2
    const out = archiveOldestBlocks(spec, "", { maxLines, protectSlug: "old" })
    expect(specLineCount(out.spec)).toBeLessThanOrEqual(maxLines)
    expect(out.spec).toContain("<!-- workstream:old:start -->")
    expect(out.spec).toContain("old prose")
    expect(out.archivedSlugs).not.toContain("old")
    expect(out.archivedSlugs.length).toBeGreaterThan(0)
  })

  test("leaves an under-cap spec and the archive untouched", () => {
    const spec = fixture()
    const out = archiveOldestBlocks(spec, "# Archive\n", { maxLines: specLineCount(spec) })
    expect(out).toEqual({ spec, archive: "# Archive\n", archivedSlugs: [] })
  })

  test("skips empty anchors and reports nothing movable instead of discarding prose", () => {
    const spec = `${REGION_START}\n<!-- workstream:empty:start --><!-- workstream:empty:end -->\n${REGION_END}\n`
    const out = archiveOldestBlocks(spec, "# Archive\n", { maxLines: 2 })
    expect(out).toEqual({ spec, archive: "# Archive\n", archivedSlugs: [] })
  })

  test("ratchet stays ordered below the hard cap", () => {
    expect(SPEC_ARCHIVE_KEEP).toBeLessThan(SPEC_ARCHIVE_THRESHOLD)
    expect(SPEC_ARCHIVE_THRESHOLD).toBeLessThan(SPEC_MAX_LINES)
  })

  test("ratchet archives down to keep once over threshold, oldest first", () => {
    const spec = fixture()
    const lines = specLineCount(spec)
    const out = archiveOldestBlocks(spec, "", { thresholdLines: lines - 3, maxLines: lines - 6 })
    expect(out.archivedSlugs[0]).toBe("old")
    expect(specLineCount(out.spec)).toBeLessThanOrEqual(lines - 6)
    expect(out.archive).toContain("old prose")
  })

  test("ratchet leaves a spec between keep and threshold alone", () => {
    const spec = fixture()
    const lines = specLineCount(spec)
    const out = archiveOldestBlocks(spec, "# Archive\n", { thresholdLines: lines, maxLines: lines - 5 })
    expect(out).toEqual({ spec, archive: "# Archive\n", archivedSlugs: [] })
  })

  test("ratchet defaults trigger below the hard cap, not at it", () => {
    // ~1,920 lines: over the 1900 threshold, far under the 2070 hard cap. The default
    // call must still rotate instead of riding the cap until a gate fails by hand.
    const spec =
      `# SPEC\n${"filler\n".repeat(1905)}${REGION_START}\n` +
      `<!-- workstream:old:start -->\n${"old prose\n".repeat(10)}<!-- workstream:old:end -->\n${REGION_END}\n`
    expect(specLineCount(spec)).toBeLessThan(SPEC_MAX_LINES)
    expect(specLineCount(spec)).toBeGreaterThan(SPEC_ARCHIVE_THRESHOLD)
    const out = archiveOldestBlocks(spec, "")
    expect(out.archivedSlugs).toEqual(["old"])
    expect(out.spec).not.toContain("old prose")
  })

  test("ratchet refuses a keep above its threshold", () => {
    expect(() => archiveOldestBlocks(fixture(), "", { thresholdLines: 5, maxLines: 9 })).toThrow(/must not exceed/)
  })
})

describe("validateAnchors", () => {
  test("flags an unbalanced anchor", () => {
    const spec = base("<!-- workstream:a:start -->\n").replace(REGION_END, "")
    expect(validateAnchors(spec).join(" ")).toMatch(/unbalanced|missing/)
  })

  test("flags duplicate slugs", () => {
    const spec = base()
      .replace(REGION_END, "<!-- workstream:a:start -->\n<!-- workstream:a:end -->\n<!-- workstream:a:start -->\n<!-- workstream:a:end -->\n" + REGION_END)
    expect(validateAnchors(spec).join(" ")).toContain("duplicate")
  })

  test("listAnchors returns only balanced slugs", () => {
    const spec = base("<!-- workstream:a:start -->\nonly start\n<!-- workstream:b:start -->\n<!-- workstream:b:end -->\n")
    expect(listAnchors(spec)).toEqual(["b"])
  })

  test("flags a spec over the line cap and names the archive fix", () => {
    expect(validateAnchors(base(), 2).join(" ")).toContain("exceeds 2 lines")
    expect(validateAnchors(base(), 2).join(" ")).toContain("spec-anchors archive")
    expect(validateAnchors(base())).toEqual([])
  })

  test("reports inverted markers alone without diagnosing an empty region", () => {
    const spec = `# SPEC\n${REGION_END}\n<!-- workstream:a:start -->\nunbalanced\n${REGION_START}\n`
    expect(validateAnchors(spec)).toEqual(["per-slug-workstreams region markers are inverted"])
  })
})

describe("indexAnchors", () => {
  test("reports each balanced block's line range and first content line", () => {
    const spec = base(
      "<!-- workstream:a:start -->\n\nfirst line of a\nsecond line\n<!-- workstream:a:end -->\n<!-- workstream:b:start --><!-- workstream:b:end -->\n",
    )
    const entries = indexAnchors(spec)
    expect(entries.map((entry) => entry.slug)).toEqual(["a", "b"])
    expect(entries[0]!.summary).toBe("first line of a")
    expect(entries[0]!.endLine).toBeGreaterThan(entries[0]!.startLine)
    expect(entries[1]!.summary).toBe("")
    expect(entries[1]!.startLine).toBe(entries[1]!.endLine)
  })

  test("points at the marker lines so the block can be read by range", () => {
    const spec = base("<!-- workstream:a:start -->\nprose\n<!-- workstream:a:end -->\n")
    const lines = spec.split("\n")
    const [entry] = indexAnchors(spec)
    expect(lines[entry!.startLine - 1]).toContain("workstream:a:start")
    expect(lines[entry!.endLine - 1]).toContain("workstream:a:end")
  })

  test("ignores markers outside the region and elides a long first line", () => {
    const long = "x".repeat(200)
    const spec = `# SPEC\n<!-- workstream:outside:start -->stray<!-- workstream:outside:end -->\n${REGION_START}\n<!-- workstream:a:start -->${long}<!-- workstream:a:end -->\n${REGION_END}\n`
    const entries = indexAnchors(spec)
    expect(entries.map((entry) => entry.slug)).toEqual(["a"])
    expect(entries[0]!.summary).toHaveLength(120)
    expect(entries[0]!.summary.endsWith("…")).toBe(true)
  })

  test("returns nothing without a region", () => {
    expect(indexAnchors("# SPEC\n")).toEqual([])
  })
})

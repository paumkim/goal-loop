/**
 * Every written behavior-change note has a load-bearing reader. A merge that skipped the docs
 * pipeline (`merge-done` on a hand fast-forwarded branch) left the note's SPEC anchor unfurled,
 * so this suite pins the reader, not just the note's presence: each `<!-- behavior-change: <slug>`
 * in the live changelog needs the slug's SPEC anchor to exist, and a slug whose anchor is present
 * in SPEC.md must not still be sitting in the changelog-pending queue.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const changelog = read("docs/changelog.html")
const spec = read("SPEC.md")

/** Slugs named by the changelog's behavior-change notes, newest region only (the archive is historical). */
const notedSlugs = [...changelog.matchAll(/<!--\s*behavior-change:\s*([a-z0-9-]+)/g)].map((match) => match[1]!)

/** Slugs that own a per-slug SPEC anchor. */
const anchoredSlugs = new Set([...spec.matchAll(/<!--\s*workstream:([a-z0-9-]+):start\s*-->/g)].map((match) => match[1]!))

describe("behavior-change notes reach their SPEC anchor", () => {
  test("the changelog carries notes and SPEC carries anchors (the checks below are not vacuous)", () => {
    expect(notedSlugs.length).toBeGreaterThan(10)
    expect(anchoredSlugs.size).toBeGreaterThan(10)
  })

  test("every noted slug has a folded SPEC anchor", () => {
    const unfolded = [...new Set(notedSlugs)].filter((slug) => !anchoredSlugs.has(slug)).sort()
    expect(unfolded).toEqual([])
  })

  test("no anchored slug is still waiting in the changelog-pending queue", () => {
    const pendingDir = join(ROOT, ".goal-loop", "changelog-pending")
    if (!existsSync(pendingDir)) return
    const stranded = readdirSync(pendingDir)
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3))
      .filter((slug) => anchoredSlugs.has(slug))
    expect(stranded).toEqual([])
  })
})

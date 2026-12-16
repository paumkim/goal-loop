/**
 * `docs/assets` is not a dumping ground: every file in it must be referenced by a surface that
 * can actually show it (a docs page, a docs script/stylesheet, or the README). Orphaned assets
 * are invisible dead weight in the published site, so this pins the invariant that caught the
 * five goal-era leftovers removed with this suite. Matches the basename, so a page may embed
 * the asset by relative path or by raw URL.
 */
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const DOCS = join(ROOT, "docs")

const surfaces = [
  "README.md",
  ...readdirSync(DOCS)
    .filter((name) => /\.(?:html|js|css)$/.test(name))
    .map((name) => join("docs", name)),
]

const corpus = surfaces.map((path) => readFileSync(join(ROOT, path), "utf8")).join("\n")
const assets = readdirSync(join(DOCS, "assets")).sort()

describe("docs/assets", () => {
  test("is non-empty and every asset is referenced by a docs surface", () => {
    expect(assets.length).toBeGreaterThan(0)
    for (const asset of assets) {
      expect(corpus, `${asset} is orphaned: no docs page, script, stylesheet or README references it`).toContain(asset)
    }
  })
})

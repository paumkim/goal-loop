/**
 * Regression guard for the duplicate `id="search"` in docs/index.html: app.js used
 * getElementById("search") and got the <section>, so the first keystroke rendered with
 * `undefined` and threw inside DOMContentLoaded, aborting tab initialization too.
 *
 * Two invariants are pinned: every id is unique on every docs page, and the id app.js
 * resolves is carried by the search <input> (the ToC anchor targets the section instead).
 */
import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const DOCS = join(import.meta.dir, "..", "..", "docs")
const pages = readdirSync(DOCS).filter((name) => name.endsWith(".html")).sort()
const page = (name: string): string => readFileSync(join(DOCS, name), "utf8")
const ids = (html: string): string[] => [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!)
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const tagWithId = (html: string, id: string): string | undefined =>
  new RegExp(`<[a-z][^>]*\\bid="${escape(id)}"[^>]*>`, "i").exec(html)?.[0]

const app = page("app.js")
const index = page("index.html")
// What getElementById actually hands to the input handler in app.js.
const resolvedId = /const\s+inp\s*=\s*document\.getElementById\("([^"]+)"\)/.exec(app)?.[1]

describe("docs page ids", () => {
  test("every docs page declares at least one id (uniqueness pass is not vacuous)", () => {
    expect(pages.filter((name) => ids(page(name)).length === 0)).toEqual([])
  })

  test("every id is unique per docs page", () => {
    const dupes: string[] = []
    for (const name of pages) {
      const counts = new Map<string, number>()
      for (const id of ids(page(name))) counts.set(id, (counts.get(id) ?? 0) + 1)
      for (const [id, n] of counts) if (n > 1) dupes.push(`${name}: #${id} appears ${n} times`)
    }
    expect(dupes).toEqual([])
  })
})

describe("docs search input resolution", () => {
  test("app.js resolves a search input, not a container", () => {
    expect(resolvedId).toBeDefined()
    const tag = tagWithId(index, resolvedId ?? "")
    expect(tag).toBeDefined()
    expect(tag?.startsWith("<input")).toBe(true)
    expect(tag).toContain('type="search"')
  })

  test("the section and the search input have distinct ids", () => {
    const sectionId = /<section\b[^>]*\bid="([^"]+)"[^>]*>\s*<h2>Search<\/h2>/.exec(index)?.[1]
    expect(sectionId).toBeDefined()
    expect(sectionId).not.toBe(resolvedId)
  })

  test("the table-of-contents Search anchor targets the section, not the input", () => {
    const sectionId = /<section\b[^>]*\bid="([^"]+)"[^>]*>\s*<h2>Search<\/h2>/.exec(index)?.[1]
    expect(index).toContain(`<a href="#${sectionId}">Search</a>`)
    expect(tagWithId(index, sectionId ?? "")?.startsWith("<section")).toBe(true)
  })
})

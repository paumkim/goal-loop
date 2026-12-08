/**
 * The README and the docs home explain goal-loop with two hand-authored SVG diagrams. This suite
 * keeps them honest: the assets exist, are accessible standalone SVGs with no active content, stay
 * structurally balanced, and are embedded with real alt text on both surfaces. It pins structure,
 * not prose, so the wording can improve without updating the test.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const SVG_ASSETS = ["docs/assets/goal-loop-flow.svg", "docs/assets/goal-loop-pipeline.svg"]
const README_RAW_BASE = "https://raw.githubusercontent.com/paumkim/goal-loop/main/"

const readme = read("README.md")
const home = read("docs/index.html")

/** Open minus close for one element; SVG is XML, so an unbalanced pair silently drops content. */
const tagBalance = (svg: string, tag: string): number => {
  const opens = svg.match(new RegExp(`<${tag}\\b`, "g"))?.length ?? 0
  const closes = svg.match(new RegExp(`</${tag}>`, "g"))?.length ?? 0
  return opens - closes
}

describe.each(SVG_ASSETS)("%s", (asset) => {
  test("exists as a standalone, labelled SVG", () => {
    expect(existsSync(join(ROOT, asset))).toBe(true)
    const svg = read(asset)
    expect(svg.trimStart().startsWith("<svg")).toBe(true)
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true)
    expect(svg).toContain('role="img"')
    const labelledBy = svg.match(/aria-labelledby="([^"]+)"/)?.[1]?.split(/\s+/) ?? []
    expect(labelledBy.length).toBeGreaterThan(0)
    for (const id of labelledBy) expect(svg).toContain(`id="${id}"`)
    expect(svg).toContain("<title")
    expect(svg).toContain("<desc")
  })

  test("is inert: no scripts, no external references, no raw control characters", () => {
    const svg = read(asset)
    expect(svg).not.toContain("<script")
    expect(svg).not.toMatch(/href="https?:/)
    expect(svg).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/)
  })

  test("is structurally balanced", () => {
    const svg = read(asset)
    for (const tag of ["svg", "g", "text"]) {
      expect(tagBalance(svg, tag), `<${tag}> is unbalanced`).toBe(0)
    }
  })
})

describe("surfaces that carry the diagrams", () => {
  test("the README embeds both diagrams with descriptive alt text", () => {
    for (const asset of SVG_ASSETS) expect(readme).toContain(`${README_RAW_BASE}${asset}`)
    const longAltImages = readme.match(/!\[[^\]]{20,}\]\(/g)?.length ?? 0
    expect(longAltImages).toBeGreaterThanOrEqual(SVG_ASSETS.length)
  })

  test("the docs home embeds both diagrams inside their explainer sections", () => {
    for (const asset of SVG_ASSETS) {
      const src = asset.replace("docs/", "")
      expect(home).toContain(`src="${src}"`)
      expect(home).toMatch(new RegExp(`<img class="diagram" src="${src}" alt="[^"]{20,}"`))
    }
    expect(home).toContain('id="what"')
    expect(home).toContain('id="parallel"')
  })
})

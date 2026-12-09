/**
 * Pins the GOAL_LOOP_* environment surface to the documents that explain it.
 * Every `GOAL_LOOP_*` name read (i.e. referenced anywhere) in src/ must be documented in README.md,
 * docs/config.html AND docs/install.html, and every name documented in any of those files must actually
 * be referenced in src/ or be an install.sh override — so the documented env lists can never drift from
 * the code or from each other. install.sh's escape hatches (SOURCE/REF/BIN_DIR/NO_RUN) are a separate,
 * install-time surface documented on the install page: they are pinned to install.sh, never read by the
 * plugin, and never appear in README.md or docs/config.html.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

const TOKEN = /GOAL_LOOP_[A-Z0-9_]+/g

const tokensIn = (text: string): Set<string> => new Set(text.match(TOKEN) ?? [])

/** Every GOAL_LOOP_* occurrence anywhere under src/ (config.ts reads the option overrides; index.ts reads PROBE). */
const srcTokens = (): Set<string> => {
  const found = new Set<string>()
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry.name)) for (const token of tokensIn(readFileSync(full, "utf8"))) found.add(token)
    }
  }
  walk(join(ROOT, "src"))
  return found
}

const src = srcTokens()
const readme = tokensIn(readFileSync(join(ROOT, "README.md"), "utf8"))
const configHtml = tokensIn(readFileSync(join(ROOT, "docs", "config.html"), "utf8"))
const installHtml = tokensIn(readFileSync(join(ROOT, "docs", "install.html"), "utf8"))
/** install.sh's own install-time overrides: documented on the install page, never read by the plugin. */
const installer = tokensIn(readFileSync(join(ROOT, "install.sh"), "utf8"))

const sorted = (set: Set<string>): string[] => [...set].sort()

describe("GOAL_LOOP_* environment variables", () => {
  test("src/ references at least one variable (the suite cannot pass vacuously)", () => {
    expect(src.size).toBeGreaterThanOrEqual(10)
  })

  test("every variable read in src/ is documented in README.md", () => {
    expect(sorted(new Set([...src].filter((token) => !readme.has(token))))).toEqual([])
  })

  test("every variable documented in README.md is read in src/", () => {
    expect(sorted(new Set([...readme].filter((token) => !src.has(token))))).toEqual([])
  })

  test("every variable read in src/ is documented in docs/config.html", () => {
    expect(sorted(new Set([...src].filter((token) => !configHtml.has(token))))).toEqual([])
  })

  test("every variable documented in docs/config.html is read in src/", () => {
    expect(sorted(new Set([...configHtml].filter((token) => !src.has(token))))).toEqual([])
  })

  test("every variable read in src/ is documented in docs/install.html", () => {
    expect(sorted(new Set([...src].filter((token) => !installHtml.has(token))))).toEqual([])
  })

  test("every variable documented in docs/install.html is read in src/ or is an install.sh override", () => {
    expect(sorted(new Set([...installHtml].filter((token) => !src.has(token) && !installer.has(token))))).toEqual([])
  })

  test("README.md and docs/config.html document the identical variable set", () => {
    expect(sorted(readme)).toEqual(sorted(configHtml))
  })

  test("docs/install.html documents the plugin surface plus install.sh's overrides", () => {
    expect(sorted(installHtml)).toEqual(sorted(new Set([...src, ...installer])))
  })

  test("the documented set matches the code set exactly (same size, no stragglers)", () => {
    expect(readme.size).toBe(src.size)
    expect(configHtml.size).toBe(src.size)
    expect(installHtml.size).toBe(new Set([...src, ...installer]).size)
    expect(sorted(readme)).toEqual(sorted(src))
  })
})

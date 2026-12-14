/**
 * Docs coverage gate — the narrow, named check the /loop armed for the docs workstream.
 *
 * docs/config.html is the page that documents every option `resolveConfig()` accepts. This suite
 * pins three mechanical presences there, no more:
 *   1. Every `DEFAULTS` key (src/core/foundation/config.ts), by its documented option name, appears as a row
 *      in the config.html options table.
 *   2. Every `GOAL_LOOP_*` env var referenced in src/core/foundation/config.ts — the module `resolveConfig`
 *      lives in, i.e. exactly the env surface resolveConfig reads — appears in docs/config.html.
 *   3. docs/index.html's description of this gate names the live `GOAL_LOOP_*` prefix, not the retired
 *      `OPENCODE_GOAL_*` one (config.ts reads only `GOAL_LOOP_*`; see name-fields.test.ts on the rename).
 *
 * The value-level pins (documented default === code default) live in config-defaults.test.ts; the
 * src-wide bidirectional token pin lives in env-vars.test.ts. This gate is the presence floor and is
 * mutation-verified by removing a documented row: the gate fails, reverting passes.
 *
 * `resolveConfig({}, {})` is evaluated against a deliberately empty env object, never process.env.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULTS } from "../../src/core/foundation/config.ts"

const ROOT = join(import.meta.dir, "..", "..")
const configHtml = readFileSync(join(ROOT, "docs", "config.html"), "utf8")
const indexHtml = readFileSync(join(ROOT, "docs", "index.html"), "utf8")
const configSource = readFileSync(join(ROOT, "src", "core", "foundation", "config.ts"), "utf8")

/** docs/config.html options table: `<tr><td><code>name</code></td><td>TYPE</td><td>default</td>…` rows. */
const parseConfigHtmlTable = (html: string): Set<string> => {
  const rows = new Set<string>()
  for (const match of html.matchAll(/<tr><td><code>([\w.]+)<\/code><\/td>/g)) {
    if (match[1]) rows.add(match[1])
  }
  return rows
}

const htmlRows = parseConfigHtmlTable(configHtml)

/** The option name each DEFAULTS key is documented under (the evaluator-nested ones are prefixed). */
const DEFAULTS_TO_DOC_NAME: Record<keyof typeof DEFAULTS, string> = {
  maxTranscriptChars: "evaluator.maxTranscriptChars",
  maxOutputTokens: "evaluator.maxOutputTokens",
  timeoutMs: "evaluator.timeoutMs",
  verifyTimeoutMs: "evaluator.verifyTimeoutMs",
  verifyProfile: "evaluator.verifyProfile",
  verifyConcurrency: "evaluator.verifyConcurrency",
  consensus: "evaluator.consensus",
  maxTurns: "maxTurns",
  stallTurns: "stallTurns",
  checkinMinutes: "checkinMinutes",
  maxIdleCheckins: "maxIdleCheckins",
  maxRetries: "maxRetries",
  updateChannel: "update.channel",
  updateMode: "update.mode",
  maxLoops: "maxLoops",
  learningPath: "learning.path",
  maxConditionChars: "maxConditionChars",
  commitBranch: "commitBranch",
}

/** Every GOAL_LOOP_* token referenced in src/core/foundation/config.ts (comments included — a doc comment is where the env surface is declared). */
const configEnvVars = (): Set<string> => new Set(configSource.match(/GOAL_LOOP_[A-Z0-9_]+/g) ?? [])

const sorted = (set: Set<string>): string[] => [...set].sort()

describe("docs coverage gate — docs/config.html covers the resolveConfig surface", () => {
  test("the gate cannot pass vacuously: config.ts references the full env surface and config.html parses rows", () => {
    // resolveConfig reads the goal-loop env surface; a regex that matched nothing must fail here, not pass silently.
    expect(configEnvVars().size).toBeGreaterThanOrEqual(14)
    expect(htmlRows.size).toBeGreaterThanOrEqual(20)
  })

  test("every DEFAULTS key is documented in docs/config.html", () => {
    const missing = sorted(new Set(Object.values(DEFAULTS_TO_DOC_NAME).filter((name) => !htmlRows.has(name))))
    expect(missing, `docs/config.html is missing DEFAULTS option(s): ${missing.join(", ")}`).toEqual([])
  })

  test("every GOAL_LOOP_* env var resolveConfig reads appears in docs/config.html", () => {
    const missing = sorted(new Set([...configEnvVars()].filter((token) => !configHtml.includes(token))))
    expect(missing, `docs/config.html is missing env var(s) read by resolveConfig: ${missing.join(", ")}`).toEqual([])
  })

  test("docs/index.html names the live GOAL_LOOP_* env prefix, not the retired OPENCODE_GOAL_* one", () => {
    // index.html describes this gate; the retired prefix (see name-fields.test.ts) must not be presented as the surface resolveConfig reads.
    expect(indexHtml.includes("OPENCODE_GOAL_*"), "docs/index.html still presents the retired OPENCODE_GOAL_* prefix").toBe(false)
    expect(indexHtml.includes("GOAL_LOOP_*"), "docs/index.html must describe the gate as pinning GOAL_LOOP_* vars").toBe(true)
  })

  test("the DEFAULTS key set and the documented-name map are in one-to-one correspondence (no key left unmapped)", () => {
    // A DEFAULTS key added without a doc-name entry would silently escape the presence check otherwise.
    expect(Object.keys(DEFAULTS_TO_DOC_NAME).sort()).toEqual(Object.keys(DEFAULTS).sort())
  })
})

/** Every page the site publishes (README.md's "Published site" group, minus data and assets). */
const sitePages = ["index.html", "install.html", "architecture.html", "runtime.html", "config.html", "core.html", "changelog.html"] as const
const readPage = (name: string): string => readFileSync(join(ROOT, "docs", name), "utf8")

describe("docs site layout and readability", () => {
  test("every published page uses the shared stylesheet and resolves its in-page anchors", () => {
    for (const page of sitePages) {
      const html = readPage(page)
      expect(html.includes('<link rel="stylesheet" href="styles.css">'), `${page} must use the shared stylesheet`).toBe(true)
      expect(html.includes('<main id="main"'), `${page} must have the shared main landmark`).toBe(true)
      const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]))
      const anchors = [...html.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]!)
      expect(anchors.filter((anchor) => !ids.has(anchor)), `${page} has unresolved in-page anchors`).toEqual([])
    }
  })

  test("no prose paragraph is a wall of text", () => {
    // 900 chars is roughly five lines at the site's 74ch measure; longer prose should be a
    // list, table or callout instead of one paragraph.
    const offenders: string[] = []
    for (const page of sitePages) {
      for (const match of readPage(page).matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)) {
        const paragraph = match[1]!
        if (paragraph.length > 900) offenders.push(`${page}: ${paragraph.length} chars starting "${paragraph.slice(0, 50)}…"`)
      }
    }
    expect(offenders).toEqual([])
  })
})

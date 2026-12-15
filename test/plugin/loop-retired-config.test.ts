/**
 * Retirement guard for the `/loop` configuration surface: `maxLoops` and the update
 * preferences it read are gone from the plugin config (the CLI still owns update prefs).
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULTS } from "../../src/core/foundation/config.ts"
import * as parse from "../../src/core/parse.ts"

const ROOT = join(import.meta.dir, "..", "..")

describe("the /loop configuration is retired", () => {
  test("maxLoops and the plugin update prefs are gone", () => {
    expect("maxLoops" in DEFAULTS).toBe(false)
    expect("updateChannel" in DEFAULTS).toBe(false)
    expect("updateMode" in DEFAULTS).toBe(false)
    expect("parseGoalLoopDirective" in parse).toBe(false)
  })

  test("the config page no longer advertises them", () => {
    const config = readFileSync(join(ROOT, "docs/config.html"), "utf8")
    expect(config).not.toContain("maxLoops")
  })
})

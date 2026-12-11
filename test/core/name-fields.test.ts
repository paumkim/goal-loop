/**
 * Name-field consistency after the `goal-loop` rename (Workstream LXXIX).
 *
 * The rename touched the product, package, plugin ids, CLI file and mirror dir. Every field that names
 * the product must agree with the one shipped identity, so this suite pins the fields that can drift
 * independently: `package.json` `name`, the lockfile workspace `name`, the `bin` map, the server/TUI
 * plugin ids (the shipped default exports, plus `dist/tui.js`), the
 * default mirror directory (a real write/read roundtrip), the docs search index, and the documented
 * option floors against `resolveConfig()`.
 *
 * The pre-rename names are historical only: no bin alias, no legacy package spec and no
 * `OPENCODE_GOAL_*` env prefix survives (see SPEC's naming declaration).
 *
 * Retired-identifier absence and evaluator-wiring presence in the sources are mechanical invariants
 * with no behavioral harness; they live in the wiring-audit gate (script/gate/wiring-audit.ts:
 * retired-identifier-vocabulary-absent, legacy-product-names-absent, evaluator-wiring-present), not
 * here. This suite reads only shipped artifacts and docs as text.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { GoalSnapshot, UsageSnapshot } from "../../src/core/foundation/types.ts"
import { createGoalMirror } from "../../src/core/judging/mirror.ts"
import serverPlugin from "../../src/plugin/setup.ts"
import tuiPlugin from "../../src/tui/app.tsx"
const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")
const pkg = JSON.parse(read("package.json")) as {
  name: string
  version: string
  bin: Record<string, string>
  files: string[]
}
const zero: UsageSnapshot = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
describe("name fields", () => {
  test("package.json names the package goal-loop", () => {
    expect(pkg.name).toBe("goal-loop")
  })
  test("bun.lock's workspace name equals package.json's name", () => {
    const locked = /"workspaces":\s*\{\s*"":\s*\{\s*"name":\s*"([^"]+)"/.exec(read("bun.lock"))?.[1]
    expect(locked).toBe(pkg.name)
  })
  test("bin maps goal-loop to the executable CLI", () => {
    expect(pkg.bin["goal-loop"]).toBe("./bin/goal-loop.mjs")
    const cli = statSync(join(ROOT, "bin/goal-loop.mjs"))
    expect(cli.mode & 0o111).not.toBe(0)
    expect(read("bin/goal-loop.mjs")).toContain(`const FALLBACK_VERSION = "${pkg.version}"`)
    expect(pkg.files).toContain("install.sh")
  })
  test("plugin ids are goal-loop (server) and goal-loop.tui (TUI), via the shipped default exports and dist", () => {
    expect((serverPlugin as unknown as { id: string }).id).toBe("goal-loop")
    expect((tuiPlugin as unknown as { id: string }).id).toBe("goal-loop.tui")
    expect(read("dist/tui.js")).toContain("goal-loop.tui")
    expect(read("dist/tui.js")).not.toContain("opencode-goal.tui")
  })
  test("the mirror directory is goal-loop-mirror: the default mirror writes there, and the config docs say so", () => {
    const mirror = createGoalMirror()
    const sessionID = "ses_namefields_mirror"
    const snapshot: GoalSnapshot = {
      version: 1,
      id: "goal-namefields",
      sessionID,
      directory: "/tmp/m",
      condition: "ship it",
      status: "achieved",
      reason: "met: shipped",
      setAt: 1_800_000_000_000,
      startedAt: 1_800_000_000_000,
      turns: 1,
      stall: 0,
      retries: 0,
      checkins: 0,
      baseline: zero,
      history: [],
      elapsedMs: 0,
      evaluating: false,
      waiting: false,
    }
    try {
      mirror.write(snapshot)
      expect(existsSync(join(tmpdir(), "goal-loop-mirror", `${sessionID}.json`))).toBe(true)
      expect(mirror.read(sessionID, "/tmp/m")?.condition).toBe("ship it")
    } finally {
      mirror.remove(sessionID)
    }
    expect(read("docs/config.html")).toContain("/goal-loop-mirror/")
  })
  test("the docs advertise the goal-loop CLI, not a removed npm global install", () => {
    const install = read("docs/install.html")
    expect(install).toContain("goal-loop")
    expect(install).not.toContain("npm i -g")
  })
  test("maxConditionChars: documented floor (0) matches resolveConfig()", () => {
    expect(resolveConfig({ maxConditionChars: 0 }, {}).maxConditionChars).toBe(0)
    expect(read("README.md")).toContain("Condition length cap (min 0)")
    expect(read("docs/config.html")).toContain("<code>maxConditionChars</code></td><td>int ≥0</td>")
  })
})

/** SPEC's naming declaration: the one place that defines the current identity and the legacy map. */
const spec = read("SPEC.md")
const namingBlock = /<!-- naming:start -->([\s\S]*?)<!-- naming:end -->/.exec(spec)?.[1] ?? ""
describe("SPEC naming declaration", () => {
  test("the SPEC title and naming block name goal-loop, not the repo slug", () => {
    expect(spec.split("\n")[0]).toBe("# SPEC — current behavior of goal-loop")
    expect(namingBlock).toContain("bin/goal-loop.mjs")
    expect(namingBlock).toContain("goal-loop.tui")
    expect(namingBlock).toContain("goal-loop-mirror")
    expect(namingBlock).toContain("github:paumkim/goal-loop#v")
  })
  test("every pre-rename name SPEC still uses is mapped to a current name that exists", () => {
    const pairs: Array<[string, string]> = [
      ["bin/opencode-goal.mjs", "bin/goal-loop.mjs"],
      ["opencode-goal.tui", "goal-loop.tui"],
      ["opencode-goal-mirror", "goal-loop-mirror"],
      ["github:paumkim/opencode-goalv2", "github:paumkim/goal-loop"],
    ]
    for (const [legacy, current] of pairs) {
      expect(spec, `${legacy} still appears in SPEC history`).toContain(legacy)
      expect(namingBlock, `${legacy} is declared legacy`).toContain(legacy)
      expect(namingBlock, `${legacy} maps to ${current}`).toContain(current)
    }
    // The current names exist behaviorally above: the shipped TUI plugin id, the default mirror dir.
    expect(existsSync(join(ROOT, "bin/goal-loop.mjs"))).toBe(true)
    expect((tuiPlugin as unknown as { id: string }).id).toBe("goal-loop.tui")
  })
  test("shipped artifacts carry no pre-rename product name outside the declared legacy surface", () => {
    for (const file of ["dist/tui.js", "bin/goal-loop.mjs"]) {
      const text = read(file)
      expect(text, file).not.toContain("opencode-goal.tui")
      expect(text, file).not.toContain("opencode-goal-mirror")
      expect(text, file).not.toContain('PLUGIN_ID = "opencode-goal"')
    }
  })
  test("the pre-rename surface is gone: no bin alias, no package spec, no env prefix", () => {
    expect(pkg.bin["opencode-goal"]).toBeUndefined()
    expect(read("bin/goal-loop.mjs")).not.toContain("PLUGIN_PACKAGE")
    expect(read("bin/goal-loop.mjs")).toContain("github:paumkim/goal-loop#v")
    // The GOAL_LOOP_ env prefix itself is pinned in the sources by the wiring-audit gate.
  })

  test("evaluator vocabulary: judge is a prose verb, checking is UI-only, identifiers use evaluator", () => {
    expect(namingBlock).toContain("`evaluator`")
    expect(namingBlock).toContain("prose verb")
    expect(namingBlock).toContain("`checking` is the literal TUI label")
    expect(namingBlock).toContain("armPlanScope")
    // Every identifier the declaration lists as live exists in the sources: pluginEvaluatorIDs
    // belonged to the removed legacy fresh-session routing (0c2c18e0) and was stale here.
    const internalClause = /Internal identifiers follow the\s+agent:([^;]+);/.exec(namingBlock)?.[1] ?? ""
    const internalIDs = [...internalClause.matchAll(/`([^`]+)`/g)].map((match) => match[1])
    expect(internalIDs).toEqual(["evaluatorChildren", "spawnEvaluator", "evaluatorGenerate", "asEvaluatorError"])
    // Identifier absence/presence in the sources is mechanical and pinned in the wiring-audit gate
    // (retired-identifier-vocabulary-absent, evaluator-wiring-present).
  })
})

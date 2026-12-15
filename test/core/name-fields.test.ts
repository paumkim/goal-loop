/**
 * Name-field consistency after the `goal-loop` rename (Workstream LXXIX).
 *
 * The rename touched the product, package, plugin ids and CLI file. Every field that names the
 * product must agree with the one shipped identity, so this suite pins the fields that can drift
 * independently: `package.json` `name`, the lockfile workspace `name`, the `bin` map, the
 * server/TUI plugin ids (the shipped default exports, plus `dist/tui.js`) and the docs search index.
 * The goal mirror and the evaluator option floors were retired with the goal machinery.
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
import { join } from "node:path"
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
  test("the docs advertise the goal-loop CLI, not a removed npm global install", () => {
    const install = read("docs/install.html")
    expect(install).toContain("goal-loop")
    expect(install).not.toContain("npm i -g")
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

  test("the naming declaration carries work-loop vocabulary and marks goal-era names retired", () => {
    expect(namingBlock).toContain("Work-loop vocabulary (current)")
    expect(namingBlock).toContain("`work` is the work trigger")
    expect(namingBlock).toContain("handoff note")
    expect(namingBlock).toContain("`stop` disarms")
    // The goal-era names must be declared retired, never presented as live vocabulary.
    expect(namingBlock).toContain("`evaluator`, `judge`, `verdict`, `planner` and `consensus` are retired")
    expect(namingBlock).not.toContain("Internal identifiers follow the")
    // Identifier absence/presence in the sources is mechanical and pinned in the wiring-audit gate.
  })
})

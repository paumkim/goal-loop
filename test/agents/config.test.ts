/**
 * Host-config semantics for the foreground wrappers. Unset or `true` keeps stock v2 background
 * behavior; only an explicit `false` activates a wrapper. A manual `true` is never overridden.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  parseJsonc,
  readBackgroundKey,
  readForegroundSettings,
  resolveForegroundSettings,
} from "../../src/agents/config.ts"
const dirs: string[] = []
const fixture = (name: string, body: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-agents-config-"))
  dirs.push(dir)
  const path = join(dir, name)
  writeFileSync(path, body)
  return path
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
describe("config defaults", () => {
  // Regression: on the original tree the agents grouping did not exist, so the stock-background
  // default could not be resolved at all. Unset config must never turn a wrapper on.
  test("regression: unset host config leaves stock background behavior", () => {
    const settings = readForegroundSettings({ paths: [] })
    expect(settings).toEqual({ subagentForeground: false, shellForeground: false })
  })
  test("an explicit false activates the matching wrapper", () => {
    const path = fixture("opencode.jsonc", `{\n  // foreground opt-in\n  "subagent": { "background": false },\n  "shell": { "background": false },\n}`)
    expect(readForegroundSettings({ paths: [path] })).toEqual({ subagentForeground: true, shellForeground: true })
  })
  test("an explicit true is preserved, not overridden", () => {
    const path = fixture("opencode.json", JSON.stringify({ subagent: { background: true }, shell: { background: true } }))
    expect(readForegroundSettings({ paths: [path] })).toEqual({ subagentForeground: false, shellForeground: false })
  })
  test("the experimental aliases are accepted", () => {
    const path = fixture("opencode.json", JSON.stringify({ experimental: { subagent_background: false, shell_background: false } }))
    expect(readForegroundSettings({ paths: [path] })).toEqual({ subagentForeground: true, shellForeground: true })
  })
  test("explicit keys win over the experimental alias", () => {
    const config = parseJsonc(JSON.stringify({ shell: { background: false }, experimental: { shell_background: true } }))
    expect(readBackgroundKey(config, "shell")).toBe(false)
  })
  test("the later config file supplies a key the first one omits", () => {
    const empty = fixture("opencode.jsonc", "{}")
    const json = fixture("opencode.json", JSON.stringify({ shell: { background: false } }))
    expect(readForegroundSettings({ paths: [empty, json] })).toEqual({ subagentForeground: false, shellForeground: true })
  })
  test("non-boolean values read as unset", () => {
    const config = parseJsonc(JSON.stringify({ subagent: { background: "false" } }))
    expect(readBackgroundKey(config, "subagent")).toBeUndefined()
  })
  test("JSONC comments and trailing commas are tolerated", () => {
    const config = parseJsonc(`{\n  /* block */\n  "shell": { "background": false }, // line\n}`)
    expect(readBackgroundKey(config, "shell")).toBe(false)
  })
  test("unparseable input reads as an empty config", () => {
    expect(parseJsonc("{ not json")).toEqual({})
    expect(resolveForegroundSettings({ subagent: undefined, shell: undefined })).toEqual({
      subagentForeground: false,
      shellForeground: false,
    })
  })
})
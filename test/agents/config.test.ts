/**
 * Host-config semantics for the foreground wrappers. Unset or `true` keeps stock v2 background
 * behavior; only an explicit `false` activates a wrapper. A manual `true` is never overridden.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  defaultConfigPaths,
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
  test("a present non-boolean background is traced via onError, the alias still salvages, and absent stays silent", () => {
    // `"false"` as a string previously read as unset: the wrapper never activated, no trace.
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    const config = parseJsonc(JSON.stringify({ subagent: { background: "false" }, experimental: { subagent_background: false } }))
    expect(readBackgroundKey(config, "subagent", onError)).toBe(false)
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("subagent.background must be a boolean")
    expect(readBackgroundKey(parseJsonc("{}"), "subagent", onError)).toBeUndefined()
    expect(reported).toHaveLength(1)
    // A non-object section traces too, and a throwing hook is fenced off.
    expect(readBackgroundKey(parseJsonc(JSON.stringify({ shell: "off" })), "shell", onError)).toBeUndefined()
    expect(reported).toHaveLength(2)
    expect(String(reported[1])).toContain("shell must be an object")
    expect(readBackgroundKey(parseJsonc(JSON.stringify({ shell: { background: "no" } })), "shell", () => { throw new Error("hook failed") })).toBeUndefined()
  })
  test("JSONC comments and trailing commas are tolerated", () => {
    const config = parseJsonc(`{\n  /* block */\n  "shell": { "background": false }, // line\n}`)
    expect(readBackgroundKey(config, "shell")).toBe(false)
  })
  test("string values survive JSONC stripping: comment markers and trailing-comma shapes stay literal", () => {
    // A regex strip read `//` in a string as a line comment and `,}` as a trailing comma,
    // silently rewriting globs, paths and snippets (or dropping the whole config as unparseable).
    const config = parseJsonc(`{\n  "shell": { "background": false },\n  "glob": "src//**",\n  "snippet": "a/*b*/c",\n  "comma": "x,}y",\n  "quote": "say \\"// hi\\"",\n}`)
    expect(readBackgroundKey(config, "shell")).toBe(false)
    expect(config.glob).toBe("src//**")
    expect(config.snippet).toBe("a/*b*/c")
    expect(config.comma).toBe("x,}y")
    expect(config.quote).toBe('say "// hi"')
  })
  test("unparseable input reads as an empty config", () => {
    expect(parseJsonc("{ not json")).toEqual({})
    expect(resolveForegroundSettings({ subagent: undefined, shell: undefined })).toEqual({
      subagentForeground: false,
      shellForeground: false,
    })
  })
  test("an unparseable config is reported through onError; valid input stays silent", () => {
    // A malformed user config otherwise reads as "unset" exactly like an unreadable one, so an
    // explicit `background: false` in it would silently never activate its wrapper.
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    expect(parseJsonc("{ not json", onError)).toEqual({})
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("SyntaxError")
    expect(parseJsonc(JSON.stringify({ shell: { background: false } }), onError)).toEqual({ shell: { background: false } })
    expect(reported).toHaveLength(1)
  })
  test("a parseable config with a non-object root is reported through onError and reads as empty; a throwing hook is fenced", () => {
    // Valid JSON whose root is an array/scalar/null is not a user config object: folding it
    // silently to {} read exactly like "unset", losing an explicit background:false with no trace.
    for (const raw of ['["shell"]', '"shell"', "42", "null", "true"]) {
      const reported: unknown[] = []
      expect(parseJsonc(raw, (error) => reported.push(error))).toEqual({})
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("host config has invalid shape")
    }
    expect(parseJsonc('["shell"]', () => { throw new Error("hook failed") })).toEqual({})
    // A valid object (even empty) stays silent.
    const reported: unknown[] = []
    expect(parseJsonc("{}", (error) => reported.push(error))).toEqual({})
    expect(reported).toEqual([])
  })
  test("a malformed first config file is reported and the next path still applies", () => {
    const malformed = fixture("opencode.jsonc", "{ not json")
    const fallback = fixture("opencode.json", JSON.stringify({ subagent: { background: false } }))
    const reported: unknown[] = []
    const settings = readForegroundSettings({
      paths: [malformed, fallback],
      onError: (error) => {
        reported.push(error)
      },
    })
    expect(settings).toEqual({ subagentForeground: true, shellForeground: false })
    expect(reported).toHaveLength(1)
  })
  test("a throwing onError hook does not break the parse or skip the next path", () => {
    const malformed = fixture("opencode.jsonc", "{ not json")
    const fallback = fixture("opencode.json", JSON.stringify({ shell: { background: false } }))
    const settings = readForegroundSettings({
      paths: [malformed, fallback],
      onError: () => {
        throw new Error("hook failed")
      },
    })
    expect(settings).toEqual({ subagentForeground: false, shellForeground: true })
    expect(parseJsonc("{ not json", () => {
      throw new Error("hook failed")
    })).toEqual({})
  })
  test("a non-missing host-config read failure is reported through onError and the next path still applies; a missing file stays silent", () => {
    // A directory where the config file belongs fails readFileSync with EISDIR, not ENOENT.
    // Folding that to "unset" silently lost an explicit `background: false` with no trace.
    const dir = mkdtempSync(join(tmpdir(), "goal-agents-config-"))
    dirs.push(dir)
    const unreadable = join(dir, "opencode.jsonc")
    mkdirSync(unreadable)
    const fallback = fixture("opencode.json", JSON.stringify({ subagent: { background: false } }))
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    expect(readForegroundSettings({ paths: [join(dir, "missing.jsonc")], onError })).toEqual({
      subagentForeground: false,
      shellForeground: false,
    })
    expect(reported).toEqual([])

    expect(readForegroundSettings({ paths: [unreadable, fallback], onError })).toEqual({
      subagentForeground: true,
      shellForeground: false,
    })
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("EISDIR")
  })
  test("a throwing onError hook does not break the host-config read or skip the next path", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-agents-config-"))
    dirs.push(dir)
    const unreadable = join(dir, "opencode.jsonc")
    mkdirSync(unreadable)
    const fallback = fixture("opencode.json", JSON.stringify({ shell: { background: false } }))
    const settings = readForegroundSettings({
      paths: [unreadable, fallback],
      onError: () => {
        throw new Error("hook failed")
      },
    })
    expect(settings).toEqual({ subagentForeground: false, shellForeground: true })
  })
  // The installer resolves the global config dir as `$XDG_CONFIG_HOME/opencode` (bin/goal-loop.mjs, docs/install.html);
  // the foreground reader hardcoding `~/.config/opencode` meant a custom-XDG user's explicit
  // `background: false` in their real host config silently never activated the wrapper.
  test("an absolute XDG_CONFIG_HOME selects $XDG_CONFIG_HOME/opencode ahead of the home default", () => {
    const home = mkdtempSync(join(tmpdir(), "goal-agents-home-"))
    const xdg = mkdtempSync(join(tmpdir(), "goal-agents-xdg-"))
    dirs.push(home, xdg)
    const xdgDir = join(xdg, "opencode")
    mkdirSync(xdgDir)
    writeFileSync(join(xdgDir, "opencode.jsonc"), JSON.stringify({ subagent: { background: false } }))
    const homeDir = join(home, ".config", "opencode")
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(join(homeDir, "opencode.jsonc"), "{}")

    expect(defaultConfigPaths(home, { XDG_CONFIG_HOME: xdg })).toEqual([
      join(xdgDir, "opencode.jsonc"),
      join(xdgDir, "opencode.json"),
    ])
    expect(readForegroundSettings({ home, env: { XDG_CONFIG_HOME: xdg } })).toEqual({
      subagentForeground: true,
      shellForeground: false,
    })
    // Unset XDG keeps the home default; a non-absolute XDG is ignored per the XDG spec.
    expect(readForegroundSettings({ home, env: {} })).toEqual({ subagentForeground: false, shellForeground: false })
    expect(readForegroundSettings({ home, env: { XDG_CONFIG_HOME: "relative/xdg" } })).toEqual({
      subagentForeground: false,
      shellForeground: false,
    })
    // Explicit paths still win over the XDG default.
    const explicit = fixture("opencode.json", JSON.stringify({ shell: { background: false } }))
    expect(readForegroundSettings({ paths: [explicit], home, env: { XDG_CONFIG_HOME: xdg } })).toEqual({
      subagentForeground: false,
      shellForeground: true,
    })
  })
})
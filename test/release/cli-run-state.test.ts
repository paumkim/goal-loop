/**
 * Tests for `goal-loop start` / `goal-loop stop` in bin/goal-loop.mjs: the marker paths,
 * the idempotent messages, dry-run, cross-scope notes, and the status line.
 *
 * Every test operates on throwaway directories; the real ~/.config is never touched because
 * scope resolution is driven by an injected env and cwd.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveRunScope, start, stop, status, runCli } from "../../bin/goal-loop.mjs"

const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function fakeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-loop-run-state-"))
  scratchDirs.push(dir)
  return dir
}
function envFor(home: string, xdg?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH ?? "" }
  if (xdg !== undefined) env.XDG_CONFIG_HOME = xdg
  return env
}

describe("resolveRunScope", () => {
  test("global defaults to ~/.config/goal-loop/stopped", () => {
    const home = fakeHome()
    expect(resolveRunScope([], { env: envFor(home), cwd: home })).toEqual({
      scope: "global",
      dir: join(home, ".config", "goal-loop"),
      file: join(home, ".config", "goal-loop", "stopped"),
    })
  })

  test("global honors an absolute XDG_CONFIG_HOME", () => {
    const home = fakeHome()
    const xdg = join(home, "xdg")
    expect(resolveRunScope(["--global"], { env: envFor(home, xdg), cwd: home }).file).toBe(join(xdg, "goal-loop", "stopped"))
  })

  test("a relative XDG_CONFIG_HOME is ignored", () => {
    const home = fakeHome()
    expect(resolveRunScope([], { env: envFor(home, "relative/xdg"), cwd: home }).file).toBe(join(home, ".config", "goal-loop", "stopped"))
  })

  test("--project outside a repository targets the cwd's .goal-loop", () => {
    const home = fakeHome()
    const cwd = join(home, "repo")
    expect(resolveRunScope(["--project"], { env: envFor(home), cwd })).toEqual({
      scope: "project",
      dir: join(cwd, ".goal-loop"),
      file: join(cwd, ".goal-loop", "stopped"),
    })
  })

  test("--project from a subfolder targets the checkout root", () => {
    const home = fakeHome()
    const root = join(home, "repo")
    const sub = join(root, "pkg", "src")
    mkdirSync(sub, { recursive: true })
    mkdirSync(join(root, ".git"))
    // The plugin reads the marker at resolveProjectRoot (the repo root), so a subfolder
    // marker would be a silent no-op.
    expect(resolveRunScope(["--project"], { env: envFor(home), cwd: sub })).toEqual({
      scope: "project",
      dir: join(root, ".goal-loop"),
      file: join(root, ".goal-loop", "stopped"),
    })
  })

  test("--project in a worktree anchors at the worktree root's .git file", () => {
    const home = fakeHome()
    const root = join(home, "wt")
    const sub = join(root, "docs")
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/wt\n")
    expect(resolveRunScope(["--project"], { env: envFor(home), cwd: sub }).dir).toBe(join(root, ".goal-loop"))
  })
})

describe("stop / start", () => {
  test("stop writes the marker, is idempotent, and start removes it", () => {
    const home = fakeHome()
    const opts = { env: envFor(home), cwd: home }
    const file = join(home, ".config", "goal-loop", "stopped")

    const first = stop([], opts)
    expect(first.code).toBe(0)
    expect(first.stdout).toContain(`stopped goal-loop (${file})`)
    expect(existsSync(file)).toBe(true)

    const again = stop([], opts)
    expect(again.stdout).toContain(`already stopped (${file})`)

    const started = start([], opts)
    expect(started.code).toBe(0)
    expect(started.stdout).toContain(`started goal-loop (removed ${file})`)
    expect(existsSync(file)).toBe(false)

    const noop = start([], opts)
    expect(noop.stdout).toContain(`already running (no marker at ${file})`)
  })

  test("--project writes and removes the project marker", () => {
    const home = fakeHome()
    const cwd = join(home, "repo")
    const opts = { env: envFor(home), cwd }
    const file = join(cwd, ".goal-loop", "stopped")

    expect(stop(["--project"], opts).code).toBe(0)
    expect(existsSync(file)).toBe(true)
    expect(start(["--project"], opts).code).toBe(0)
    expect(existsSync(file)).toBe(false)
  })

  test("--project start and stop reject a symlinked .goal-loop without outside effects", () => {
    const home = fakeHome()
    const cwd = join(home, "repo")
    const outside = join(home, "outside")
    const opts = { env: envFor(home), cwd }
    const outsideMarker = join(outside, "stopped")
    mkdirSync(cwd, { recursive: true })
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(cwd, ".goal-loop"))

    expect(() => stop(["--project"], opts)).toThrow(/outside the project root/)
    expect(existsSync(outsideMarker)).toBe(false)
    writeFileSync(outsideMarker, "")
    expect(() => start(["--project"], opts)).toThrow(/outside the project root/)
    expect(existsSync(outsideMarker)).toBe(true)
  })

  test("--dry-run writes and removes nothing", () => {
    const home = fakeHome()
    const opts = { env: envFor(home), cwd: home }
    const file = join(home, ".config", "goal-loop", "stopped")

    expect(stop(["--dry-run"], opts).stdout).toContain(`dry-run: would stop goal-loop (write ${file})`)
    expect(existsSync(file)).toBe(false)

    writeFileSync(join(home, "existing"), "") // sanity: the scratch home is writable
    stop([], opts)
    expect(start(["--dry-run"], opts).stdout).toContain(`dry-run: would start goal-loop (remove ${file})`)
    expect(existsSync(file)).toBe(true)
  })

  test("start reports a marker left at the other scope", () => {
    const home = fakeHome()
    const cwd = join(home, "repo")
    const opts = { env: envFor(home), cwd }
    stop(["--global"], opts)
    stop(["--project"], opts)
    const result = start(["--project"], opts)
    expect(result.stdout).toContain(`note: still stopped by the global marker ${join(home, ".config", "goal-loop", "stopped")}`)
  })

  test("--global and --project together are refused by runCli", async () => {
    const home = fakeHome()
    const result = await runCli(["stop", "--global", "--project"], { env: envFor(home), cwd: home })
    expect(result.code).toBe(2)
    expect(result.stderr).toContain("--global and --project are mutually exclusive")
  })
})

describe("status and dispatch", () => {
  test("status reports running, then the stopping markers", () => {
    const home = fakeHome()
    const cwd = join(home, "repo")
    const opts = { env: envFor(home), cwd }

    expect(status([], opts).stdout).toContain("run:      running")
    expect(status([], opts).stdout).toContain(`markers:  global: ${join(home, ".config", "goal-loop", "stopped")}, project: ${join(cwd, ".goal-loop", "stopped")}`)

    stop(["--global"], opts)
    expect(status([], opts).stdout).toContain(`run:      stopped (global: ${join(home, ".config", "goal-loop", "stopped")})`)

    stop(["--project"], opts)
    expect(status([], opts).stdout).toContain(", project: ")
  })

  test("runCli dispatches start and stop", async () => {
    const home = fakeHome()
    const opts = { env: envFor(home), cwd: home }
    expect((await runCli(["stop"], opts)).stdout).toContain("stopped goal-loop")
    expect((await runCli(["start"], opts)).stdout).toContain("started goal-loop")
  })

  test("help lists both commands", async () => {
    const result = await runCli(["--help"])
    expect(result.stdout).toContain("goal-loop stop")
    expect(result.stdout).toContain("goal-loop start")
  })
})

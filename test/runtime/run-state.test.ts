/**
 * Run state: the two stop markers (`goal-loop stop` writes one, `goal-loop start` removes it)
 * that every integration checks at load. Either marker means stopped; a non-absolute
 * XDG_CONFIG_HOME is ignored per the XDG spec.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readRunState, runStatePaths } from "../../src/runtime/run-state.ts"

const dirs: string[] = []
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-run-state-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})
const marker = (file: string): void => {
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, "")
}
const markerLink = (file: string, target: string): void => {
  mkdirSync(join(file, ".."), { recursive: true })
  symlinkSync(target, file)
}

describe("runStatePaths", () => {
  test("an absolute XDG_CONFIG_HOME selects the global marker directory", () => {
    const home = scratch()
    const xdg = join(home, "xdg")
    const paths = runStatePaths({ HOME: home, XDG_CONFIG_HOME: xdg }, "/proj")
    expect(paths.global).toBe(join(xdg, "goal-loop", "stopped"))
    expect(paths.project).toBe(join("/proj", ".goal-loop", "stopped"))
  })

  test("no XDG (or a relative one) falls back to ~/.config", () => {
    const home = scratch()
    expect(runStatePaths({ HOME: home }, "/proj").global).toBe(join(home, ".config", "goal-loop", "stopped"))
    expect(runStatePaths({ HOME: home, XDG_CONFIG_HOME: "relative/xdg" }, "/proj").global).toBe(join(home, ".config", "goal-loop", "stopped"))
  })
})

describe("readRunState", () => {
  test("running when neither marker is present", () => {
    const home = scratch()
    const project = scratch()
    const state = readRunState({ HOME: home }, project)
    expect(state.stopped).toBe(false)
    expect(state.markers).toEqual([])
  })

  test("the global marker stops every project", () => {
    const home = scratch()
    const project = scratch()
    marker(join(home, ".config", "goal-loop", "stopped"))
    const state = readRunState({ HOME: home }, project)
    expect(state.stopped).toBe(true)
    expect(state.markers).toEqual(["global"])
  })

  test("the project marker stops only its project", () => {
    const home = scratch()
    const project = scratch()
    const other = scratch()
    marker(join(project, ".goal-loop", "stopped"))
    expect(readRunState({ HOME: home }, project).markers).toEqual(["project"])
    expect(readRunState({ HOME: home }, other).stopped).toBe(false)
  })

  test("both markers are reported in global-then-project order", () => {
    const home = scratch()
    const project = scratch()
    marker(join(home, ".config", "goal-loop", "stopped"))
    marker(join(project, ".goal-loop", "stopped"))
    expect(readRunState({ HOME: home }, project).markers).toEqual(["global", "project"])
  })

  test("a directory at the marker path counts as present", () => {
    const home = scratch()
    const project = scratch()
    mkdirSync(join(project, ".goal-loop", "stopped"), { recursive: true })
    expect(readRunState({ HOME: home }, project).stopped).toBe(true)
  })

  test("dangling and looping marker symlinks fail closed at both scopes", () => {
    const home = scratch()
    const project = scratch()
    markerLink(join(home, ".config", "goal-loop", "stopped"), join(home, "missing-global"))
    markerLink(join(project, ".goal-loop", "stopped"), "stopped")
    const state = readRunState({ HOME: home }, project)
    expect(state.stopped).toBe(true)
    expect(state.markers).toEqual(["global", "project"])
  })

  test("a symlink to an existing marker counts as present", () => {
    const home = scratch()
    const project = scratch()
    const target = join(project, "existing-marker")
    writeFileSync(target, "")
    markerLink(join(project, ".goal-loop", "stopped"), target)
    expect(readRunState({ HOME: home }, project).markers).toEqual(["project"])
  })
})

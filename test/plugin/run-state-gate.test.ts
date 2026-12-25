/**
 * The run-state gate in the server plugin: while `goal-loop stop`'s marker is present, setup
 * registers nothing (no agents, tools, hooks, RPC or scaffold) and returns no cleanup.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { cleanupRepositories, context, repository } from "./helpers"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  cleanupRepositories()
})

const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-run-state-gate-"))
  dirs.push(dir)
  return dir
}

/** Isolate the global marker from the developer's real config for one test. */
async function withXdg<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = dir
  try {
    return await fn()
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = saved
  }
}

const writeMarker = (file: string): void => {
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, "")
}

describe("run-state gate", () => {
  test("a project stop marker makes setup register nothing", () => withXdg(scratch(), async () => {
    const directory = repository()
    writeMarker(join(directory, ".goal-loop", "stopped"))
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    expect(dispose).toBeUndefined()
    expect(calls.commands).toEqual([])
    expect(calls.agents).toEqual([])
    expect(calls.tools).toEqual([])
    expect(Object.keys(hooks)).toEqual([])
  }))

  test("a global stop marker makes setup register nothing", () => withXdg(scratch(), async () => {
    writeMarker(join(process.env.XDG_CONFIG_HOME as string, "goal-loop", "stopped"))
    const directory = repository()
    const { ctx, calls } = context(directory)
    expect(await (plugin as any).setup(ctx)).toBeUndefined()
    expect(calls.commands).toEqual([])
  }))

  test("no marker: setup registers as usual", () => withXdg(scratch(), async () => {
    const directory = repository()
    const { ctx, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(calls.commands.map((command: any) => command.name)).toEqual(["reset-context", "sandbox"])
    } finally {
      await dispose?.()
    }
  }))
})

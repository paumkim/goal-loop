/**
 * Retirement guard for the bare `/loop` update surface: the server plugin no longer runs the
 * update check (the `goal-loop` CLI owns updates), so the handler and its timers must stay gone.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as commands from "../../src/plugin/commands.ts"

const ROOT = join(import.meta.dir, "..", "..")

describe("the bare /loop update surface is retired", () => {
  test("the server plugin exports no bare-loop handler", () => {
    expect("createBareLoopHandler" in commands).toBe(false)
  })

  test("setup registers no update timers, and the CLI still owns updates", () => {
    const setup = readFileSync(join(ROOT, "src/plugin/setup.ts"), "utf8")
    expect(setup).not.toContain("updateTimers")
    expect(readFileSync(join(ROOT, "bin/goal-loop.mjs"), "utf8")).toContain("update")
  })
})

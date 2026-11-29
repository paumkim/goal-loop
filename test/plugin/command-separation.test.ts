/**
 * Separation guard for the two commands. `/goal` and `/goal-loop` are different functionalities with
 * different owners; these pins keep their code in separate files so a change to one cannot silently edit
 * the other. The shared arming kernel stays in `src/plugin/commands/shared.ts` and both parsers stay
 * reachable through the `src/core/parse.ts` facade, so no caller has to change when either side moves.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseGoalCommand as facadeGoal, parseGoalLoopDirective as facadeLoop } from "../../src/core/parse.ts"
import { parseGoalCommand } from "../../src/core/parse/goal.ts"
import { parseGoalLoopDirective } from "../../src/core/parse/loop.ts"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")
const exists = (path: string): boolean => existsSync(join(ROOT, path))

describe("/goal and /goal-loop separation", () => {
  test("each command owns its own folder and files", () => {
    for (const path of [
      "src/plugin/goal/command.ts",
      "src/plugin/goal-loop/command.ts",
      "src/plugin/goal-loop/bare.ts",
      "src/plugin/goal-loop/raw-directive.ts",
      "src/core/parse/goal.ts",
      "src/core/parse/loop.ts",
    ]) expect(exists(path), path).toBe(true)
  })

  test("facade re-exports the same parser functions as their owning files", () => {
    expect(facadeGoal).toBe(parseGoalCommand)
    expect(facadeLoop).toBe(parseGoalLoopDirective)
    expect(parseGoalCommand("clear", 10)).toEqual({ type: "clear" })
    expect(parseGoalLoopDirective("/goal-loop-3 build it")).toEqual({ objective: "build it", maxLoops: 3 })
  })

  test("the two command surfaces do not import each other", () => {
    expect(read("src/plugin/goal/command.ts")).not.toContain("goal-loop/command.ts")
    for (const file of ["command.ts", "bare.ts", "raw-directive.ts"]) {
      expect(read(`src/plugin/goal-loop/${file}`)).not.toContain("../goal/command.ts")
    }
    expect(read("src/core/parse/goal.ts")).not.toContain("parseGoalLoopDirective")
    expect(read("src/core/parse/loop.ts")).not.toContain("parseGoalCommand")
  })

  test("the registration facade only delegates", () => {
    const facade = read("src/plugin/commands.ts")
    expect(facade).toContain("executeGoalCommand")
    expect(facade).toContain("executeGoalLoopCommand")
    expect(facade).not.toContain("await arm({")
    expect(facade).not.toContain("parseGoalCommand")
  })

  test("/loop is a registered alias of the /goal-loop handler", () => {
    const facade = read("src/plugin/commands.ts")
    // Both names use the same loop=true path, so /loop needs no second handler.
    expect(facade).toContain('addCommand("loop", LOOP_DESCRIPTION, true)')
    expect(facade).toContain('addCommand("goal-loop", LOOP_DESCRIPTION, true)')
  })

  test("the shared prompt hook delegates raw loop directives instead of parsing them", () => {
    const hooks = read("src/hooks.ts")
    expect(hooks).toContain("handleGoalLoopDirective")
    expect(hooks).not.toContain("parseGoalLoopDirective")
  })
})

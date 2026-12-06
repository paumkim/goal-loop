/**
 * The judge-driven `/loop` state machine used to live in these three runtime modules: the controller
 * advanced it, the evaluator planned its next condition and summarised its context, and the compactor
 * fired at its iteration boundary. `/goal` still uses the controller and evaluator, and the host owns
 * compaction, so none of those dead entry points may come back. Source-text pins catch a reintroduced
 * declaration/call even when no current test exercises it; prototype pins catch a method that survived
 * under a different call site.
 *
 * Formally kept pin (residual-src-read-test-pins): retired-symbol absence has no behavioral
 * equivalent — a reintroduced entry point no current test exercises must still red.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { GoalController } from "../../src/runtime/controller/core.ts"
import { Evaluator } from "../../src/runtime/evaluator.ts"
import { AutoCompactor } from "../../src/runtime/compactor.ts"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

const RUNTIME_FILES = [
  "src/runtime/controller/core.ts",
  "src/runtime/evaluator.ts",
  "src/runtime/compactor.ts",
] as const

const RETIRED = [
  "loopAdvance",
  "armFromPrompt",
  "onCompactionLanded",
  "nextGoal",
  "summarize",
  "compactAtBoundary",
  "isBusy",
  "passGate",
] as const

describe("legacy loop entry points are absent from the runtime", () => {
  test("no retired declaration, property or call remains in controller, evaluator or compactor", () => {
    for (const path of RUNTIME_FILES) {
      const source = read(path)
      expect(source.length, `${path} must be readable`).toBeGreaterThan(100)
      for (const symbol of RETIRED) {
        // A whole-word match covers declarations (`loopAdvance()`), calls (`this.summarize()`),
        // properties (`record.nextGoal`) and imports, without depending on the exact syntax used.
        expect(new RegExp(`\\b${symbol}\\b`).test(source), `${path} still carries ${symbol}`).toBe(false)
      }
    }
  })

  test("the live classes expose their surviving methods, not the retired loop methods", () => {
    const controllerMethods = Object.getOwnPropertyNames(GoalController.prototype)
    const evaluatorMethods = Object.getOwnPropertyNames(Evaluator.prototype)
    const compactorMethods = Object.getOwnPropertyNames(AutoCompactor.prototype)

    expect(controllerMethods).toContain("snapshot")
    expect(controllerMethods).not.toContain("loopAdvance")
    expect(controllerMethods).not.toContain("armFromPrompt")
    expect(evaluatorMethods).toContain("evaluate")
    expect(evaluatorMethods).toContain("isEvaluating")
    expect(evaluatorMethods).not.toContain("nextGoal")
    expect(evaluatorMethods).not.toContain("summarize")
    expect(compactorMethods).toContain("noteCompactionStarted")
    expect(compactorMethods).toContain("noteCompactionEnded")
    expect(compactorMethods).not.toContain("onCompactionLanded")
    expect(compactorMethods).not.toContain("compactAtBoundary")
  })
})

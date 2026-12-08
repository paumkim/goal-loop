/**
 * The judge-driven `/loop` state machine used to live in these three runtime modules: the controller
 * advanced it, the evaluator planned its next condition and summarised its context, and the compactor
 * fired at its iteration boundary. `/goal` still uses the controller and evaluator, and the host owns
 * compaction, so none of those dead entry points may come back. Prototype pins catch a method that
 * survived under a different call site; retired-symbol absence from the three module sources is
 * mechanical and now lives in the wiring-audit gate (`retired-legacy-loop-symbols-absent` in
 * script/gate/wiring-audit.ts) — the enumerating harness for a reintroduced entry point no current
 * test exercises.
 */
import { describe, expect, test } from "bun:test"
import { GoalController } from "../../src/runtime/controller/core.ts"
import { Evaluator } from "../../src/runtime/evaluator.ts"
import { AutoCompactor } from "../../src/runtime/compactor.ts"

describe("legacy loop entry points are absent from the runtime", () => {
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
    expect(compactorMethods).toContain("noteCompactionEnded")
    // The in-flight marker had no reader left after the threshold-compaction removal: it is retired too.
    expect(compactorMethods).not.toContain("noteCompactionStarted")
    expect(compactorMethods).not.toContain("onCompactionLanded")
    expect(compactorMethods).not.toContain("compactAtBoundary")
  })
})

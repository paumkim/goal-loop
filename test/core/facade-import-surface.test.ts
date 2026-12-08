/**
 * Facade → implementation import-surface pin.
 *
 * A facade is a thin re-export module: the four inventoried core facades point at their agents
 * implementation, and the loose root files (`src/index.ts`, `src/harness.ts`, `src/tui.tsx`) point
 * into their subtrees. Nothing else would notice if a facade were rewired to a different module:
 * every consumer keeps importing the same names, and only indirect behavior would drift. This test
 * imports each facade and its implementation(s) and asserts every re-exported runtime symbol is the
 * same reference, and every type-only re-export keeps the implementation's declared surface.
 *
 * Extend FACADES when a new facade appears. check-boundaries.mjs already fails on an unclassified
 * loose file, so this list and the tree cannot silently diverge.
 */
import { describe, expect, test } from "bun:test"

import * as evaluatorAgentImpl from "../../src/agents/evaluator.ts"
import * as plannerImpl from "../../src/agents/planner.ts"
import * as evaluatorPromptImpl from "../../src/agents/prompts/evaluator.ts"
import * as plannerPromptImpl from "../../src/agents/prompts/planner.ts"
import * as evaluatorAgentFacade from "../../src/core/judging/evaluator-agent.ts"
import * as plannerFacade from "../../src/core/judging/planner.ts"
import * as evaluatorPromptFacade from "../../src/core/prompts/evaluator.ts"
import * as plannerPromptFacade from "../../src/core/prompts/planner.ts"
import * as harnessFacade from "../../src/harness.ts"
import * as rootFacade from "../../src/index.ts"
import * as harnessImpl from "../../src/plugin/harness/index.ts"
import * as rootImpl from "../../src/plugin/index.ts"
import * as tuiFacade from "../../src/tui.tsx"
import * as tuiAppImpl from "../../src/tui/app.tsx"
import * as tuiIntentImpl from "../../src/tui/intent.ts"

import type * as evaluatorPromptTypes from "../../src/agents/prompts/evaluator.ts"
import type * as harnessTypes from "../../src/plugin/harness/index.ts"
import type * as plannerTypes from "../../src/agents/planner.ts"
import type * as tuiIntentTypes from "../../src/tui/intent.ts"

interface FacadePin {
  readonly facade: string
  readonly exports: object
  readonly impls: readonly object[]
}

/**
 * One row per facade. `impls` lists every module the facade re-exports from; a symbol matches when
 * it is the same reference in any of them.
 */
const FACADES: readonly FacadePin[] = [
  { facade: "src/core/judging/evaluator-agent.ts", exports: evaluatorAgentFacade, impls: [evaluatorAgentImpl] },
  { facade: "src/core/judging/planner.ts", exports: plannerFacade, impls: [plannerImpl] },
  { facade: "src/core/prompts/evaluator.ts", exports: evaluatorPromptFacade, impls: [evaluatorPromptImpl] },
  { facade: "src/core/prompts/planner.ts", exports: plannerPromptFacade, impls: [plannerPromptImpl] },
  { facade: "src/index.ts", exports: rootFacade, impls: [rootImpl] },
  { facade: "src/harness.ts", exports: harnessFacade, impls: [harnessImpl] },
  { facade: "src/tui.tsx", exports: tuiFacade, impls: [tuiAppImpl, tuiIntentImpl] },
]

/** `true` only when the two declared types are mutually assignable. */
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

/**
 * One entry per type-only re-export (types are erased, so a runtime reference check cannot see
 * them). A rewired or drifted declared type flips its entry to `false` and the pin below fails.
 */
type TypePins = [
  Equal<plannerFacade.PlannedGoal, plannerTypes.PlannedGoal>,
  Equal<evaluatorPromptFacade.EvaluationFacts, evaluatorPromptTypes.EvaluationFacts>,
  Equal<harnessFacade.ArmInput, harnessTypes.ArmInput>,
  Equal<tuiFacade.AgentIntent, tuiIntentTypes.AgentIntent>,
  Equal<tuiFacade.IntentSignal, tuiIntentTypes.IntentSignal>,
  Equal<tuiFacade.ToolActivity, tuiIntentTypes.ToolActivity>,
  Equal<tuiFacade.ActivityMap, tuiIntentTypes.ActivityMap>,
]

describe("facade import surface", () => {
  for (const pin of FACADES) {
    test(`${pin.facade} re-exports its implementation's own references`, () => {
      const exported = Object.entries(pin.exports as Record<string, unknown>)
      // A facade with no runtime exports would pass vacuously.
      expect(exported.length).toBeGreaterThan(0)
      const mismatched = exported
        .filter(([name, value]) => !pin.impls.some((impl) => (impl as Record<string, unknown>)[name] === value))
        .map(([name]) => name)
      expect(mismatched).toEqual([])
    })
  }

  test("type-only re-exports keep the implementation's declared surface", () => {
    const pins: TypePins = [true, true, true, true, true, true, true]
    expect(pins.every(Boolean)).toBe(true)
  })
})

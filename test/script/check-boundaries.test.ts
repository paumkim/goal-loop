/**
 * Boundary rule, mutation-checked: `node script/check-boundaries.mjs` builds
 * the src/ import graph and fails on any edge against the layering in
 * CONVENTIONS.md / ADR 0001 (core < runtime/agents < plugin/tui, sibling
 * layers never import, type-only upward only to the runtime contract
 * modules). The real tree must pass; fabricated trees prove the checker
 * actually fails on a forbidden edge instead of printing guidance and
 * exiting 0 (the starter script's old behavior). The four inventoried
 * core -> agents facade pairs are also pinned behaviorally: a facade that
 * stops re-exporting the implementation's own values has nothing left to
 * except, and the stale-exception check fails.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  EVALUATOR_AGENT_ID as facadeEvaluatorId,
  verdictFromNativeReport as facadeVerdict,
} from "../../src/core/judging/evaluator-agent.ts"
import {
  EVALUATOR_AGENT_ID as implEvaluatorId,
  verdictFromNativeReport as implVerdict,
} from "../../src/agents/evaluator.ts"
import {
  PLAN_COMPLETION_KIND as facadePlanKind,
  planGoalRequest as facadePlanGoalRequest,
} from "../../src/core/judging/planner.ts"
import {
  PLAN_COMPLETION_KIND as implPlanKind,
  planGoalRequest as implPlanGoalRequest,
} from "../../src/agents/planner.ts"
import {
  evaluateInSession as facadeEvaluateInSession,
  systemReminder as facadeSystemReminder,
} from "../../src/core/prompts/evaluator.ts"
import {
  evaluateInSession as implEvaluateInSession,
  systemReminder as implSystemReminder,
} from "../../src/agents/prompts/evaluator.ts"
import {
  continuation as facadeContinuation,
  directive as facadeDirective,
} from "../../src/core/prompts/planner.ts"
import {
  continuation as implContinuation,
  directive as implDirective,
} from "../../src/agents/prompts/planner.ts"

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

const ROOT = join(import.meta.dir, "..", "..")
const SCRIPT = join(ROOT, "script", "check-boundaries.mjs")

interface BoundaryRun {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

function runBoundaries(cwd: string, args: readonly string[] = []): BoundaryRun {
  const result = spawnSync("node", [SCRIPT, ...args], { cwd, encoding: "utf8" })
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
}

const fixtureDirs: string[] = []
afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Write a tiny src/ tree (`relative/path.ts` -> source) into a temp root and return it. */
function makeTree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "goal-loop-boundaries-"))
  fixtureDirs.push(root)
  for (const [rel, source] of Object.entries(files)) {
    const full = join(root, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, source)
  }
  return root
}

describe("check-boundaries on this repo", () => {
  test("the real src/ graph satisfies the layering rule", () => {
    const run = runBoundaries(ROOT)
    expect(run.stderr).toBe("")
    expect(run.status).toBe(0)
    expect(run.stdout).toContain("ok (")
    expect(run.stdout).toContain("4 inventoried facade exceptions")
  })

  test("an empty-string root is bad argv, not the cwd", () => {
    const run = runBoundaries(ROOT, [""])
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("unexpected argument")
    expect(run.stdout).not.toContain("ok (")
  })

  test("a missing src/ tree fails closed instead of passing an empty graph", () => {
    const run = runBoundaries(makeTree({}))
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("no src/ directory")
  })
})

describe("check-boundaries mutation fixtures", () => {
  test("downward and within-layer value imports pass", () => {
    const root = makeTree({
      "src/core/foundation/types.ts": "export type Thing = number\n",
      "src/runtime/store.ts":
        'import type { Thing } from "../core/foundation/types.ts"\nexport const store: Thing = 1\n',
      "src/plugin/setup.ts":
        'import { store } from "../runtime/store.ts"\nimport type { Thing } from "../core/foundation/types.ts"\nexport const setup: Thing = store\n',
      "src/tui/app.ts":
        'import type { Thing } from "../core/foundation/types.ts"\nexport const app: Thing = 2\n',
    })
    const run = runBoundaries(root)
    expect(run.stderr).toBe("")
    expect(run.status).toBe(0)
  })

  test("a core value import of plugin fails (upward edge)", () => {
    const root = makeTree({
      "src/plugin/thing.ts": "export const thing = 1\n",
      "src/core/bad.ts": 'import { thing } from "../plugin/thing.ts"\nexport const bad = thing\n',
    })
    const run = runBoundaries(root)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("src/core/bad.ts -> src/plugin/thing")
    expect(run.stderr).toContain("downward only")
  })

  test("a dynamic upward import fails", () => {
    const root = makeTree({
      "src/plugin/thing.ts": "export const thing = 1\n",
      "src/core/bad.ts": 'export const load = () => import("../plugin/thing.ts")\n',
    })
    const run = runBoundaries(root)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("src/core/bad.ts -> src/plugin/thing")
  })

  test("plugin importing tui fails (sibling layers)", () => {
    const root = makeTree({
      "src/tui/error.ts": "export const shown = 1\n",
      "src/plugin/bad.ts": 'import { shown } from "../tui/error.ts"\nexport const bad = shown\n',
    })
    const run = runBoundaries(root)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("sibling layers never import")
  })

  test("runtime importing agents fails (sibling layers)", () => {
    const root = makeTree({
      "src/agents/evaluator.ts": "export const agent = 1\n",
      "src/runtime/bad.ts": 'import { agent } from "../agents/evaluator.ts"\nexport const bad = agent\n',
    })
    const run = runBoundaries(root)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("sibling layers never import")
  })

  test("type-only upward to a contract module passes; to anything else fails", () => {
    const passes = makeTree({
      "src/runtime/ports.ts": "export interface Logger { readonly warn: (message: string) => void }\n",
      "src/core/uses-logger.ts":
        'import type { Logger } from "../runtime/ports.ts"\nexport type UsesLogger = Logger\n',
    })
    expect(runBoundaries(passes).status).toBe(0)

    const fails = makeTree({
      "src/plugin/thing.ts": "export interface Thing { readonly id: string }\n",
      "src/core/uses-thing.ts":
        'import type { Thing } from "../plugin/thing.ts"\nexport type UsesThing = Thing\n',
    })
    const run = runBoundaries(fails)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("type-only")
  })

  test("a specifier mentioned only in a comment is not an edge", () => {
    const root = makeTree({
      "src/plugin/thing.ts": "export const thing = 1\n",
      "src/core/clean.ts":
        '// import { thing } from "../plugin/thing.ts" — discussed, not imported\nexport const clean = 1\n',
    })
    const run = runBoundaries(root)
    expect(run.status).toBe(0)
  })

  test("an inventoried facade edge passes, and a vanished one fails as stale", () => {
    const passes = makeTree({
      "src/agents/evaluator.ts": "export const EVALUATOR_AGENT_ID = \"evaluator\"\n",
      "src/core/judging/evaluator-agent.ts":
        'export { EVALUATOR_AGENT_ID } from "../../agents/evaluator.ts"\n',
    })
    expect(runBoundaries(passes).status).toBe(0)

    const stale = makeTree({
      "src/agents/evaluator.ts": "export const EVALUATOR_AGENT_ID = \"evaluator\"\n",
      "src/core/judging/evaluator-agent.ts": "export const EVALUATOR_AGENT_ID = \"evaluator\"\n",
    })
    const run = runBoundaries(stale)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("stale boundary exception")
  })

  test("an unclassified new src/ subtree fails until it is assigned a layer", () => {
    const root = makeTree({
      "src/features/widget.ts": "export const widget = 1\n",
    })
    const run = runBoundaries(root)
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("unclassified src file src/features/widget.ts")
  })
})

describe("inventoried core facades re-export the agents implementation itself", () => {
  test("evaluator-agent facade", () => {
    expect(facadeEvaluatorId).toBe(implEvaluatorId)
    expect(facadeVerdict).toBe(implVerdict)
  })

  test("planner facade", () => {
    expect(facadePlanKind).toBe(implPlanKind)
    expect(facadePlanGoalRequest).toBe(implPlanGoalRequest)
  })

  test("prompts/evaluator facade", () => {
    expect(facadeSystemReminder).toBe(implSystemReminder)
    expect(facadeEvaluateInSession).toBe(implEvaluateInSession)
  })

  test("prompts/planner facade", () => {
    expect(facadeDirective).toBe(implDirective)
    expect(facadeContinuation).toBe(implContinuation)
  })
})

/**
 * Facade import-surface pin: every facade re-export must be the implementation's own reference
 * (values) or the same declared surface (types). Mutation-checked in review: a same-behavior
 * wrapper fails the reference pin, a shadowed type fails the Equal pin.
 */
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

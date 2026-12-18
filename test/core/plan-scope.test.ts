/**
 * Retirement guard for the arm-time plan scope.
 *
 * `planScopeFor` paired a distilled planner scope with the condition it was distilled for, so a
 * failed planner could not leak the previous goal's scope into a new verdict. It was retired with
 * the goal runtime and judge agents when goal-loop retired its own goal machinery (`/goal` is the
 * host's native command now). The public entry must not re-export it; if it ever returns, this
 * file has to be repurposed onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"
import * as Index from "../../src/index.ts"

describe("arm-time plan scope is retired", () => {
  test("the public entry does not export planScopeFor", () => {
    expect("planScopeFor" in Index).toBe(false)
  })
})

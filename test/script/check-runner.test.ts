import { describe, expect, test } from "bun:test"
import {
  CHECK_ORDER,
  PARALLEL_GATES,
  SERIAL_GATES,
  firstFailureCode,
  startOrder,
  type GateResult,
} from "../../script/gate/check-runner.ts"

// The 19 steps of the sequential chain this runner replaced, in chain order.
// Pinning the full list here is what forces a deliberate classification
// decision (and a runner edit) when a gate is added to or removed from check.
const ORIGINAL_CHAIN = [
  "typecheck",
  "test:loop",
  "test:harness",
  "test:local-context",
  "test:repo-map",
  "check:shell",
  "check:dist",
  "check:tui",
  "docs:check",
  "check:invariant",
  "check:secrets",
  "check:src-reads",
  "check:bloat",
  "check:prompt",
  "check:codequality",
  "check:version",
  "check:spec",
  "check:wiring",
  "check:advancement",
]

describe("check plan", () => {
  test("covers every step of the original chain exactly once", () => {
    expect([...CHECK_ORDER]).toEqual(ORIGINAL_CHAIN)
    const planned = [...SERIAL_GATES, ...PARALLEL_GATES]
    expect(new Set(planned).size).toBe(ORIGINAL_CHAIN.length)
    expect([...planned].sort()).toEqual([...ORIGINAL_CHAIN].sort())
  })

  test("serial and parallel are disjoint and each preserves chain order", () => {
    expect(SERIAL_GATES.filter((name) => PARALLEL_GATES.includes(name))).toEqual([])
    const relative = (names: readonly string[]) =>
      ORIGINAL_CHAIN.filter((name) => names.includes(name))
    expect([...SERIAL_GATES]).toEqual(relative(SERIAL_GATES))
    expect([...PARALLEL_GATES]).toEqual(relative(PARALLEL_GATES))
  })

  test("only the writer / entry-executing / working-tree-state gates stay serial", () => {
    expect([...SERIAL_GATES]).toEqual(["check:dist", "check:tui", "check:invariant"])
  })

  test("start order runs the long pole first and keeps every gate", () => {
    const order = startOrder(PARALLEL_GATES)
    expect(order[0]).toBe("check:spec")
    expect([...order].sort()).toEqual([...PARALLEL_GATES].sort())
    expect(order.slice(1)).toEqual(PARALLEL_GATES.filter((name) => name !== "check:spec"))
  })

  test("start order without check:spec is the declared order", () => {
    expect(startOrder(["a", "b"])).toEqual(["a", "b"])
    expect(startOrder([])).toEqual([])
  })
})

describe("firstFailureCode", () => {
  const declared = ["a", "b", "c"]
  const ok = (name: string): GateResult => ({ name, code: 0 })

  test("null when every declared gate passes", () => {
    expect(firstFailureCode([ok("a"), ok("b"), ok("c")], declared)).toBeNull()
    expect(firstFailureCode([], declared)).toBeNull()
  })

  test("the earliest declared failure wins, regardless of completion order", () => {
    const results: GateResult[] = [
      { name: "c", code: 7 },
      ok("a"),
      { name: "b", code: 3 },
    ]
    expect(firstFailureCode(results, declared)).toBe(3)
  })

  test("a signal death (null code) reports as 1", () => {
    expect(firstFailureCode([{ name: "b", code: null }], declared)).toBe(1)
  })

  test("undeclared results are ignored", () => {
    expect(firstFailureCode([{ name: "zzz", code: 9 }], declared)).toBeNull()
  })
})

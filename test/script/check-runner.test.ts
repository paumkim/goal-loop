import { describe, expect, test } from "bun:test"
import {
  CHECK_ORDER,
  PARALLEL_GATES,
  SERIAL_GATES,
  firstFailureCode,
  gateReport,
  startOrder,
  type GateResult,
} from "../../script/gate/check-runner.ts"
import { runHarnessCompatibility } from "../../script/gate/harness-compatibility.ts"
import { providerById } from "../../packages/harness/src/registry.ts"
import type { Detection } from "../../packages/harness/src/detect.ts"
import type { DetailedVersionProbeResult } from "../../packages/harness/src/run.ts"
import type { HarnessProvider } from "../../packages/harness/src/types.ts"

// The sequential chain this runner replaced, in chain order (test:loop retired with /loop).
// Pinning the full list here is what forces a deliberate classification
// decision (and a runner edit) when a gate is added to or removed from check.
const ORIGINAL_CHAIN = [
  "typecheck",
  "test:harness",
  "test:local-context",
  "test:repo-map",
  "check:shell",
  "check:dist",
  "check:tui",
  "docs:check",
  "check:invariant",
  "check:harness-compatibility",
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

  test("only the writer / entry-executing / working-tree-state / provider-probe gates stay serial", () => {
    expect([...SERIAL_GATES]).toEqual(["check:dist", "check:tui", "check:invariant", "check:harness-compatibility"])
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

describe("gateReport", () => {
  const captured = (stdout: string, stderr = "") => ({ stdout, stderr })

  test("a green batch collapses to one summary line", () => {
    const results: GateResult[] = [
      { name: "a", code: 0 },
      { name: "b", code: 0 },
    ]
    const map = new Map([
      ["a", captured("a output\n")],
      ["b", captured("b output\n")],
    ])
    expect(gateReport(results, map, ["a", "b"])).toEqual([
      { stream: "stdout", text: "parallel gates: 2/2 passed\n" },
    ])
  })

  test("only failing gates keep their output, stdout before stderr, in declared order", () => {
    const results: GateResult[] = [
      { name: "c", code: 1 },
      { name: "a", code: 0 },
      { name: "b", code: 2 },
    ]
    const map = new Map([
      ["a", captured("a out\n")],
      ["b", captured("b out\n", "b err\n")],
      ["c", captured("c out\n", "c err\n")],
    ])
    expect(gateReport(results, map, ["a", "b", "c"])).toEqual([
      { stream: "stdout", text: "b out\n" },
      { stream: "stderr", text: "b err\n" },
      { stream: "stdout", text: "c out\n" },
      { stream: "stderr", text: "c err\n" },
      { stream: "stdout", text: "parallel gates: 1/3 passed\n" },
    ])
  })

  test("a signal death counts as a failure", () => {
    const results: GateResult[] = [{ name: "a", code: null }]
    expect(gateReport(results, new Map([["a", captured("died\n")]]), ["a"])).toEqual([
      { stream: "stdout", text: "died\n" },
      { stream: "stdout", text: "parallel gates: 0/1 passed\n" },
    ])
  })

  test("gates without a captured result are not counted", () => {
    const results: GateResult[] = [{ name: "a", code: 0 }]
    expect(gateReport(results, new Map([["a", captured("")]]), ["a", "missing"])).toEqual([
      { stream: "stdout", text: "parallel gates: 1/1 passed\n" },
    ])
  })
})

describe("harness compatibility gate", () => {
  const opencode = providerById("opencode")
  const pi = providerById("pi")
  const detection = (provider: HarnessProvider, found: boolean): Detection => ({
    id: provider.id,
    found,
    ...(found ? { binary: `/fake/${provider.id}` } : {}),
    configHints: [],
  })
  const versionProbe = (over: Partial<DetailedVersionProbeResult> = {}): DetailedVersionProbeResult => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
    ...over,
  })

  test("passes a compatible detected provider and skips a missing optional provider", async () => {
    const probes: string[] = []
    const result = await runHarnessCompatibility({
      providers: [opencode, pi],
      cwd: "/repo",
      detect: (provider) => detection(provider, provider.id === "opencode"),
      probe: async (provider, cwd, binary) => {
        probes.push(`${provider.id}:${cwd}:${binary}`)
        return versionProbe({ firstLine: "opencode 2.0.29", stdout: "opencode 2.0.29\n" })
      },
    })
    expect(result.code).toBe(0)
    expect(result.output).toContain("opencode: compatibility: compatible")
    expect(result.output).toContain("pi: skipped (not on PATH)")
    expect(probes).toEqual(["opencode:/repo:/fake/opencode"])
  })

  test("fails an old provider with its named minimum-version remediation", async () => {
    const result = await runHarnessCompatibility({
      providers: [opencode],
      detect: () => detection(opencode, true),
      probe: async () => versionProbe({ firstLine: "opencode 2.0.28", stdout: "opencode 2.0.28\n" }),
    })
    expect(result.code).toBe(1)
    expect(result.output).toContain("opencode: compatibility: incompatible")
    expect(result.output).toContain("minimum-version: fail")
    expect(result.output).toContain("Upgrade opencode to >=2.0.29.")
  })

  test("fails malformed, nonzero, and failed probes as unknown with check details", async () => {
    const cases = [
      [versionProbe({ firstLine: "opencode not-a-version", stdout: "opencode not-a-version\n" }), "could not parse a version"],
      [versionProbe({ exitCode: 1, firstLine: "opencode 2.0.29", stdout: "opencode 2.0.29\n" }), "version probe exited 1"],
      [versionProbe({ exitCode: null, error: "probe failed" }), "probe failed"],
    ] as const
    for (const [probeResult, message] of cases) {
      const result = await runHarnessCompatibility({
        providers: [opencode],
        detect: () => detection(opencode, true),
        probe: async () => probeResult,
      })
      expect(result.code).toBe(1)
      expect(result.output).toContain("opencode: compatibility: unknown")
      expect(result.output).toContain(message)
      expect(result.output).toContain("remediation:")
    }
  })

  test("skips cleanly when no providers are detected and never probes", async () => {
    let probeCount = 0
    const result = await runHarnessCompatibility({
      providers: [opencode, pi],
      detect: (provider) => detection(provider, false),
      probe: async () => {
        probeCount += 1
        return versionProbe()
      },
    })
    expect(result.code).toBe(0)
    expect(result.output).toContain("harness compatibility: skipped (no providers detected on PATH)")
    expect(probeCount).toBe(0)
  })
})

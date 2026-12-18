import { describe, expect, test } from "bun:test"
import { analyzeSource, overages, stripNoise, summarize, type Caps, type CodeQualityTotals } from "../../script/gate/codequality.ts"

const flat = `
export function classify(value: number): string {
  if (value < 0) return "neg"
  return value === 0 ? "zero" : "pos"
}
`

const nested = `
export function outer(items: number[]): number {
  let total = 0
  for (const item of items) {
    if (item > 0) {
      while (total < item) {
        total += 1
        if (total === item) break
      }
    }
  }
  return total
}
`

describe("analyzeSource", () => {
  test("ranks nesting and decisions above a flat function", () => {
    const [flatFn] = analyzeSource("a.ts", flat)
    const [nestedFn] = analyzeSource("b.ts", nested)
    expect(flatFn?.cyclomatic).toBe(3)
    expect(nestedFn?.cyclomatic).toBeGreaterThan(flatFn?.cyclomatic ?? 0)
    expect(nestedFn?.cognitive).toBeGreaterThan(flatFn?.cognitive ?? 0)
    expect(nestedFn?.maxNesting).toBeGreaterThanOrEqual(3)
    expect(nestedFn?.npath).toBeGreaterThan(flatFn?.npath ?? 0)
  })

  test("attributes a nested closure's decisions to the closure, not the outer function", () => {
    const code = `
function handler(flag: boolean): void {
  const inner = (): void => {
    if (flag) {
      for (let index = 0; index < 3; index += 1) return
    }
  }
  inner()
}
`
    const metrics = analyzeSource("c.ts", code)
    const inner = metrics.find((item) => item.name === "inner")
    const handler = metrics.find((item) => item.name === "handler")
    expect(inner?.cyclomatic).toBeGreaterThan(handler?.cyclomatic ?? 0)
    expect(handler?.cyclomatic).toBe(1)
  })

  test("locates the body after a default parameter object", () => {
    const code = "const o = {\n  m(opts = { x: 1 }) {\n    if (opts.x) return 1\n    return 0\n  },\n}\n"
    const [method] = analyzeSource("e.ts", code)
    expect(method?.name).toBe("m")
    expect(method?.cyclomatic).toBe(2)
    expect(method?.cognitive).toBe(1)
    expect(method?.exits).toBe(2)
    expect(method?.npath).toBe(4)
  })

  test("reads a regex after a keyword as a literal, not as code", () => {
    const plain = analyzeSource("f.ts", "function f(s: string) {\n  return s\n}\n")[0]
    const regex = analyzeSource("f.ts", "function f(s: string) {\n  return /if (a) { b }/.test(s)\n}\n")[0]
    expect(regex?.cyclomatic).toBe(plain?.cyclomatic)
    expect(regex?.cognitive).toBe(plain?.cognitive)
    expect(regex?.maxNesting).toBe(plain?.maxNesting)
    expect(regex?.npath).toBe(plain?.npath)
  })

  test("keeps division after a keyword-named property as division", () => {
    expect(stripNoise("const half = obj.return / 2\n")).toContain("2")
  })

  test("ignores keywords and braces inside strings and comments", () => {
    const code = 'function calm(): string {\n  // if (x) { return }\n  return "if { return }"\n}\n'
    const [fn] = analyzeSource("d.ts", code)
    expect(fn?.cyclomatic).toBe(1)
    expect(fn?.exits).toBe(1)
    expect(stripNoise('const s = "a{b"\n')).not.toContain("{")
  })
})

describe("summarize and overages", () => {
  test("keeps the worst function location and flags only over-cap metrics", () => {
    const totals: CodeQualityTotals = {
      functions: 2,
      worstCognitive: 9,
      worstCognitiveAt: "src/x.ts:3 big",
      totalCognitive: 12,
      worstCyclomatic: 4,
      totalCyclomatic: 6,
      maxNesting: 2,
      worstNpath: 40,
      worstExits: 3,
      totalExits: 5,
    }
    const caps: Caps = {
      functions: 10,
      worstCognitive: 8,
      totalCognitive: 20,
      worstCyclomatic: 10,
      totalCyclomatic: 20,
      maxNesting: 5,
      worstNpath: 100,
      worstExits: 10,
      totalExits: 20,
    }
    expect(overages(totals, caps)).toEqual([{ metric: "worstCognitive", value: 9, cap: 8 }])
    expect(summarize(analyzeSource("b.ts", nested)).worstCognitiveAt).toContain("outer")
  })
})

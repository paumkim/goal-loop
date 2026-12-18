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

describe("signature spans", () => {
  const spans = (code: string) => analyzeSource("s.ts", code)

  test("counts a generic function declaration", () => {
    const [fn] = spans("function pick<T>(value: T): T {\n  if (value) return value\n  return value\n}\n")
    expect(fn?.name).toBe("pick")
    expect(fn?.cyclomatic).toBe(2)
  })

  test("sees through nested parens and braces in a parameter list", () => {
    const code = "function wire(cb: (x: number) => void, opts: { a?: string } = {}): void {\n  if (opts.a) cb(1)\n}\n"
    const [fn] = spans(code)
    expect(fn?.name).toBe("wire")
    expect(fn?.cyclomatic).toBe(2)
  })

  test("takes the body after an object return type, not the type literal", () => {
    const all = spans('function shape(): { a: string } {\n  return { a: "x" }\n}\n')
    expect(all).toHaveLength(1)
    expect(all[0]?.name).toBe("shape")
    expect(all[0]?.cyclomatic).toBe(1)
  })

  test("does not count interface method signatures", () => {
    const code = "interface Port {\n  read(options: { key: string }): { ok: boolean }\n  write(value: string): void\n}\n"
    expect(spans(code)).toHaveLength(0)
  })

  test("names a typed generic arrow", () => {
    const [fn] = spans("const identity = <T,>(value: T): T => {\n  return value\n}\n")
    expect(fn?.name).toBe("identity")
  })

  test("counts an arrow whose parameter and return types are object literals", () => {
    const code = 'const build = (deps: { flag: boolean }): { text: string } => {\n  if (deps.flag) return { text: "on" }\n  return { text: "off" }\n}\n'
    const [fn] = spans(code)
    expect(fn?.name).toBe("build")
    expect(fn?.cyclomatic).toBe(2)
  })

  test("counts an inline object-literal method", () => {
    const [fn] = spans("const counter = { bump(x: number) { if (x) return 1; return 0 } }\n")
    expect(fn?.name).toBe("bump")
    expect(fn?.cyclomatic).toBe(2)
  })

  test("counts a bare-parameter arrow and skips an expression body", () => {
    const [fn] = spans("const step = x => {\n  if (x) return 1\n  return 0\n}\n")
    expect(fn?.name).toBe("step")
    expect(fn?.cyclomatic).toBe(2)
    expect(spans("const inc = (x: number) => x + 1\n")).toHaveLength(0)
  })

  test("counts a function whose return type is a string-literal union", () => {
    const [fn] = spans('function mode(flag: boolean): "a" | "b" {\n  try {\n    return flag ? "a" : "b"\n  } catch {\n    return "b"\n  }\n}\n')
    expect(fn?.name).toBe("mode")
    expect(fn?.cyclomatic).toBe(3)
  })

  test("keeps a union of object return types open until the body", () => {
    const code = "function read(path: string): { kind: \"ok\"; text: string } | { kind: \"absent\" } {\n  if (!path) return { kind: \"absent\" }\n  return { kind: \"ok\", text: path }\n}\n"
    const all = spans(code)
    expect(all).toHaveLength(1)
    expect(all[0]?.name).toBe("read")
    expect(all[0]?.cyclomatic).toBe(2)
  })

  test("does not count a type-level arrow returning an object literal", () => {
    const code = "interface Deps {\n  stop?: (id: string) => { stopped: boolean } | Promise<{ stopped: boolean }>\n}\n"
    expect(spans(code)).toHaveLength(0)
  })

  test("does not count a method-shaped return type in an arrow type", () => {
    const code = "type Rpc = { client?: { rpc?: (definition: string) => { work(input: { id: string }): Promise<{ ok?: boolean }> } } }\n"
    expect(spans(code)).toHaveLength(0)
  })

  test("reads a type member named like a statement keyword as a type, not a body", () => {
    expect(spans("type F = (x: number) => { return: string }\n")).toHaveLength(0)
    expect(spans("type F = (x: number) => { return(): string }\n")).toHaveLength(0)
    expect(spans("type F = (x: number) => { if: boolean }\n")).toHaveLength(0)
    // A member whose type is a function type is not a labeled call.
    expect(spans("type F = (x: number) => { get: (y: string) => void }\n")).toHaveLength(0)
  })

  test("counts an arrow whose body starts with a label", () => {
    const [fn] = spans("const f = () => { get: run() }\n")
    expect(fn?.name).toBe("f")
  })

  test("still reads a keyword statement as a body", () => {
    const [fn] = spans("const f = (x: number) => { if (x) return 1; while (x) x--; return 0 }\n")
    expect(fn?.name).toBe("f")
    expect(fn?.cyclomatic).toBe(3)
  })

  test("ignores braces and decisions inside a nested template literal", () => {
    const code = "const t = (x: number): string => {\n  return `a${x > 1 ? `b${x}` : \"c\"}d`\n}\n"
    const [fn] = analyzeSource("t.ts", code)
    expect(fn?.name).toBe("t")
    expect(fn?.cyclomatic).toBe(1)
    expect(stripNoise(code).split("\n")[1]?.trim()).toBe("return")
  })

  test("keeps the code after a template expression whose regex holds a quote", () => {
    const code = "const t = `\"${x.replace(/\"/g, '\"\"')}\"`\nconst after = 1\n"
    expect(stripNoise(code)).toContain("after")
  })

  test("keeps a division inside a template expression as division", () => {
    expect(stripNoise("const t = `a${x / 2}b`\nconst after = 1\n")).toContain("after")
  })

  test("counts a computed method name", () => {
    const code = "const iterable = {\n  [Symbol.asyncIterator]() {\n    if (this.done) return { done: true }\n    return { done: false }\n  },\n}\n"
    const [fn] = spans(code)
    expect(fn?.name).toBe("asyncIterator")
    expect(fn?.cyclomatic).toBe(2)
  })

  test("does not read a block after an expression-bodied arrow as its body", () => {
    expect(spans("const f = (x: string): string => x.trim()\n{\n  const y = 1\n}\n")).toHaveLength(0)
    expect(spans("const g = (x: string): string => {\n  return x.trim()\n}\n")).toHaveLength(1)
  })

  test("counts a keyword-named method when a modifier or return type proves it", () => {
    expect(spans("const o = { get if(): number { if (x) return 1; return 0 } }\n")[0]?.name).toBe("if")
    expect(spans("const o = { set if(v: number) { if (v) return } }\n")[0]?.name).toBe("if")
    expect(spans("const o = { async if(x: number) { if (x) return x } }\n")[0]?.name).toBe("if")
    expect(spans("class A { return(): number { if (x) return 1; return 0 } }\n")[0]?.name).toBe("return")
  })

  test("keeps a keyword statement a statement", () => {
    expect(spans("function f(x: number) { if (x) { return 1 } }\n")).toHaveLength(1)
    // A newline ends the modifier reading: `async` is its own statement, so `if` is a statement.
    expect(spans("const f = () => { async\nif (x) { return } }\n")).toHaveLength(1)
  })

  test("counts a method named by a numeric key", () => {
    const [fn] = spans("const o = { 1(x: number) { if (x) return x; return 0 } }\n")
    expect(fn?.name).toBe("1")
    expect(fn?.cyclomatic).toBe(2)
  })

  test("does not count a call statement followed by a block as a method", () => {
    const code = 'const report = (value: string): void => {\n  if (value) return\n}\nreport("a", ["b"])\n{\n  const local = 1\n  if (local) console.log(local)\n}\n'
    expect(spans(code).map((item) => item.name)).toEqual(["report"])
  })

  test("still counts a method whose first parameter has a string default", () => {
    const [fn] = spans('const o = { m(x = "a") { if (x) return 1; return 0 } }\n')
    expect(fn?.name).toBe("m")
    expect(fn?.cyclomatic).toBe(2)
  })
})

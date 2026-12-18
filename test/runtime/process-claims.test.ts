import { describe, expect, test } from "bun:test"
import { processClaims } from "../../src/runtime/process-claims.ts"

describe("processClaims", () => {
  test("claim wins once and release allows a later claim", () => {
    const claims = processClaims(Symbol("process-claims-unit"), 10)
    expect(claims.claim("a")).toBe(true)
    expect(claims.claim("a")).toBe(false)
    claims.release("a")
    expect(claims.claim("a")).toBe(true)
  })

  test("evicts the oldest claim past the limit", () => {
    const claims = processClaims(Symbol("process-claims-fifo"), 2)
    expect(claims.claim("a")).toBe(true)
    expect(claims.claim("b")).toBe(true)
    expect(claims.claim("c")).toBe(true)
    expect(claims.claim("a")).toBe(true) // a was evicted, so it can be claimed again
    expect(claims.claim("c")).toBe(false)
  })

  test("one Symbol.for key is one set shared by every module copy", () => {
    const key = Symbol.for("goal-loop.process-claims-test")
    const first = processClaims(key, 10)
    const second = processClaims(key, 10)
    expect(first.claim("x")).toBe(true)
    expect(second.claim("x")).toBe(false)
    second.release("x")
    expect(first.claim("x")).toBe(true)
    const shared = (globalThis as Record<symbol, Set<string> | undefined>)[key]
    expect(shared).toBeInstanceOf(Set)
    shared?.clear()
  })
})

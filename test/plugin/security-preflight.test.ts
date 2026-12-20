import { describe, expect, test } from "bun:test"
import { createSecurityPreflight } from "../../src/plugin/goal-loop/security-preflight.ts"

describe("security pre-flight state", () => {
  test("reuses a clean root independently per session until the root changes", async () => {
    const roots: string[] = []
    const preflight = createSecurityPreflight(async (root) => { roots.push(root) })
    await preflight.assert("ses_one", "/one")
    await preflight.assert("ses_one", "/one")
    await preflight.assert("ses_two", "/one")
    await preflight.assert("ses_one", "/two")
    expect(roots).toEqual(["/one", "/one", "/two"])
  })

  test("all tools in the current prompt share one successful scan", async () => {
    let calls = 0
    const preflight = createSecurityPreflight(async () => { calls++ })
    await preflight.assert("ses", "/repo")
    await preflight.assert("ses", "/repo")
    await preflight.assert("ses", "/repo")
    expect(calls).toBe(1)
  })

  test("failures are sanitized and force the next call to scan", async () => {
    let calls = 0
    let fail = true
    const preflight = createSecurityPreflight(async () => {
      calls++
      if (fail) throw new Error("raw scanner output")
    })
    const failure = await preflight.assert("ses", "/repo").then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe("security-preflight: secret scan failed")
    expect((failure as Error).message).not.toContain("raw scanner output")
    fail = false
    await preflight.assert("ses", "/repo")
    await preflight.assert("ses", "/repo")
    expect(calls).toBe(2)
  })

  test("clear resets one session or all sessions", async () => {
    let calls = 0
    const preflight = createSecurityPreflight(async () => { calls++ })
    await preflight.assert("ses_one", "/repo")
    await preflight.assert("ses_two", "/repo")
    preflight.clear("ses_one")
    await preflight.assert("ses_one", "/repo")
    await preflight.assert("ses_two", "/repo")
    preflight.clear()
    await preflight.assert("ses_two", "/repo")
    expect(calls).toBe(4)
  })
})

import { describe, expect, test } from "bun:test"
import { isRecord } from "../../../src/core/foundation/record.ts"

// isRecord is the base narrow for payloads that cross trust boundaries (host events,
// RPC wire data, session messages). Array.isArray throws on a revoked proxy, so a
// hostile carrier must yield false here instead of propagating out of the narrow —
// callers sitting outside a guard (the event router preamble) have no other catch.
describe("isRecord", () => {
  const revoked = () => {
    const handle = Proxy.revocable({}, {})
    handle.revoke()
    return handle.proxy
  }

  test("accepts plain objects and rejects arrays, null, and non-objects", () => {
    expect(isRecord({})).toBe(true)
    expect(isRecord(Object.create(null))).toBe(true)
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
    expect(isRecord(undefined)).toBe(false)
    expect(isRecord("text")).toBe(false)
    expect(isRecord(42)).toBe(false)
    expect(isRecord(() => {})).toBe(false)
  })

  test("yields false for a revoked proxy instead of throwing from Array.isArray", () => {
    expect(isRecord(revoked())).toBe(false)
  })

  test("yields false for a revoked array proxy instead of throwing", () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    expect(isRecord(handle.proxy)).toBe(false)
  })
})

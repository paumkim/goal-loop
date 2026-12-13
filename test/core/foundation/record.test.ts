import { describe, expect, test } from "bun:test"
import { isArray, isRecord } from "../../../src/core/foundation/record.ts"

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

// Same trust-boundary rationale as isRecord: context-hook and session-report
// narrows call Array.isArray on host/event fields outside any caller guard,
// so a revoked carrier must read as "not an array" instead of throwing.
describe("isArray", () => {
  const revokedArray = () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    return handle.proxy
  }
  const revokedObject = () => {
    const handle = Proxy.revocable({}, {})
    handle.revoke()
    return handle.proxy
  }

  test("accepts arrays and rejects non-arrays", () => {
    expect(isArray([])).toBe(true)
    expect(isArray([1, 2])).toBe(true)
    expect(isArray({})).toBe(false)
    expect(isArray(null)).toBe(false)
    expect(isArray(undefined)).toBe(false)
    expect(isArray("text")).toBe(false)
  })

  test("yields false for revoked proxies instead of throwing from Array.isArray", () => {
    expect(isArray(revokedArray())).toBe(false)
    expect(isArray(revokedObject())).toBe(false)
  })
})

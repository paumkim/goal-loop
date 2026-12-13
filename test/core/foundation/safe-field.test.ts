import { describe, expect, test } from "bun:test"
import { safeField, stringField } from "../../../src/core/foundation/safe-field.ts"

// Host event payloads are untrusted in-process values: a field may be a throwing getter.
// safeField reads one field and yields undefined instead of propagating, so callers'
// `typeof` checks and `??` fallbacks treat a hostile field as a missing one.
describe("safeField", () => {
  test("reads a present field and yields undefined for a missing one", () => {
    expect(safeField({ id: "a" }, "id")).toBe("a")
    expect(safeField({ id: "a" }, "missing")).toBeUndefined()
  })

  test("yields undefined for a throwing getter instead of propagating", () => {
    const hostile: Record<string, unknown> = {}
    Object.defineProperty(hostile, "reason", { get: () => { throw new Error("hostile getter") } })
    expect(safeField(hostile, "reason")).toBeUndefined()
  })

  test("stringField narrows to strings and yields undefined otherwise", () => {
    const hostile: Record<string, unknown> = {}
    Object.defineProperty(hostile, "id", { get: () => { throw new Error("hostile getter") } })
    expect(stringField({ id: "a" }, "id")).toBe("a")
    expect(stringField({ id: 7 }, "id")).toBeUndefined()
    expect(stringField(hostile, "id")).toBeUndefined()
    expect(stringField(undefined, "id")).toBeUndefined()
  })

  test("yields undefined for a revoked-proxy carrier instead of throwing", () => {
    const handle = Proxy.revocable({}, {})
    handle.revoke()
    expect(safeField(handle.proxy, "id")).toBeUndefined()
    expect(stringField(handle.proxy, "id")).toBeUndefined()
  })

  test("yields undefined for nullish and non-object values", () => {
    expect(safeField(undefined, "id")).toBeUndefined()
    expect(safeField(null, "id")).toBeUndefined()
    expect(safeField("text", "id")).toBeUndefined()
    expect(safeField(42, "id")).toBeUndefined()
  })
})

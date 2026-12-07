import { describe, expect, test } from "bun:test"
import { providerCode, providerReason } from "../../src/core/provider/render.ts"

describe("providerReason shows the provider's own words", () => {
  test("a non-blank message wins verbatim over any raw body", () => {
    expect(providerReason({ message: "You exceeded your current quota.", raw: { error: "rewritten" } })).toBe(
      "You exceeded your current quota.",
    )
  })

  test("a blank message falls through to a non-blank raw string", () => {
    expect(providerReason({ message: "   ", raw: "raw provider body" })).toBe("raw provider body")
  })

  test("a non-string raw body is rendered as its JSON text", () => {
    expect(providerReason({ raw: { error: { code: "insufficient_quota" } } })).toBe('{"error":{"code":"insufficient_quota"}}')
    expect(providerReason({ raw: 0 })).toBe("0")
    expect(providerReason({ raw: null })).toBe("null")
  })

  test("a circular raw body falls through to empty instead of throwing", () => {
    const circular: Record<string, unknown> = {}
    circular["self"] = circular
    expect(providerReason({ raw: circular })).toBe("")
  })

  test("no message and no raw body is empty", () => {
    expect(providerReason({})).toBe("")
    expect(providerReason({ raw: undefined })).toBe("")
  })
})

describe("providerCode", () => {
  test("the machine code when given, else empty", () => {
    expect(providerCode({ code: "insufficient_quota" })).toBe("insufficient_quota")
    expect(providerCode({})).toBe("")
  })
})

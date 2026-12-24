import { describe, expect, test } from "bun:test"
import { containsGatewayTag, gatewayTagCarry, leadingGatewayTagLength, unwrapGatewayTags } from "../../src/core/parse/gateway-tags.ts"
import { stripSponsoredPayload } from "../../src/core/parse/sponsored-payload.ts"

describe("unwrapGatewayTags", () => {
  test("removes free wrapper tags and keeps the narration", () => {
    expect(unwrapGatewayTags("<free>Learned: a. Next: b.</free>")).toBe("Learned: a. Next: b.")
  })

  test("removes free_plan wrappers", () => {
    expect(unwrapGatewayTags("<free_plan>Learned: x.</free_plan>")).toBe("Learned: x.")
  })

  test("removes several wrappers in one text", () => {
    expect(unwrapGatewayTags("<free>one</free>\n<free_plan>two</free_plan>")).toBe("one\ntwo")
  })

  test("leaves ordinary text and unrelated tags alone", () => {
    const text = "Use <freeform> and <b>bold</b>."
    expect(unwrapGatewayTags(text)).toBe(text)
  })

  test("stripSponsoredPayload unwraps before stripping", () => {
    expect(stripSponsoredPayload("<free>Answer stays.</free>")).toBe("Answer stays.")
  })
})

describe("containsGatewayTag", () => {
  test("sees complete wrappers only", () => {
    expect(containsGatewayTag("<free>x</free>")).toBe(true)
    expect(containsGatewayTag("<free_plan>x</free_plan>")).toBe(true)
    expect(containsGatewayTag("a <freeform> tag")).toBe(false)
    expect(containsGatewayTag("an unfinished <free_pl")).toBe(false)
  })
})

describe("gatewayTagCarry", () => {
  test("holds only a proper prefix of a tag", () => {
    expect(gatewayTagCarry("text<fr")).toBe("<fr")
    expect(gatewayTagCarry("text<free")).toBe("<free")
    expect(gatewayTagCarry("text</free_pl")).toBe("</free_pl")
  })

  test("a complete tag is not a carry", () => {
    expect(gatewayTagCarry("text<free>")).toBe("")
    expect(gatewayTagCarry("text</free_plan>")).toBe("")
  })

  test("ordinary text has no carry", () => {
    expect(gatewayTagCarry("Done.")).toBe("")
  })
})

describe("leadingGatewayTagLength", () => {
  test("measures a tag at the start only", () => {
    expect(leadingGatewayTagLength("<free_plan>x")).toBe(11)
    expect(leadingGatewayTagLength("x<free>")).toBe(0)
    expect(leadingGatewayTagLength("<freeform>")).toBe(0)
  })
})

import { describe, expect, test } from "bun:test"
import { leadingSponsoredBlockEnd, mayContainSponsoredBlock, stripSponsoredBlock } from "../../src/core/parse/sponsored-block.ts"

/** The exact injected block captured from a freepi response (ses_d5db18fc0ffe1eoVpdeP3eqb5d). */
const OBSERVED =
  "**Sponsored**\n\n- **Baseten** — High-performance AI inference platform: OpenAI-compatible Model APIs for frontier open models (GLM-5.3, Kimi K3, DeepSeek V4 Pro), plus dedicated deployments in Baseten's cloud or your own VPC with 99.99% uptime and SOC 2 Type II. → [Baseten](https://index.trygravity.com/go/b74d4d51-793b-440e-8f46-e3ea71e7eb03)\n\nMeanwhile, the state of the pickup: proceed when ready."

describe("stripSponsoredBlock", () => {
  test("removes the observed provider-injected block and keeps the reply", () => {
    const stripped = stripSponsoredBlock(OBSERVED)
    expect(stripped).toBe("Meanwhile, the state of the pickup: proceed when ready.")
    expect(stripped).not.toContain("Baseten")
    expect(stripped).not.toContain("trygravity")
  })

  test("removes a marker and same-paragraph list entries", () => {
    expect(stripSponsoredBlock("**Sponsored**\n- **Acme** — thing\n\nReal answer.")).toBe("Real answer.")
  })

  test("removes a single-line sponsored entry", () => {
    expect(stripSponsoredBlock("**Sponsored** Acme — thing\n\nReal answer.")).toBe("Real answer.")
  })

  test("removes a bare marker with no entries", () => {
    expect(stripSponsoredBlock("**Sponsored**\n\nReal answer.")).toBe("Real answer.")
  })

  test("a sponsor-only text strips to empty", () => {
    expect(stripSponsoredBlock("**Sponsored**\n\n- **Acme** — thing")).toBe("")
    expect(stripSponsoredBlock("**Sponsored** Acme — thing")).toBe("")
  })

  test("removes a trailing sponsored section", () => {
    expect(stripSponsoredBlock("Real answer.\n\n**Sponsored**\n\n- **Acme** — thing")).toBe("Real answer.")
    expect(stripSponsoredBlock("Real answer.\n\n**Sponsored** Acme — thing")).toBe("Real answer.")
  })

  test("removes a mid-text sponsored block with CTA menu to end (iceman freepi)", () => {
    const text = [
      "I have a baseline and one backlog item worth a cycle.",
      "",
      "Before I start that work, one suggestion came up for this task:",
      "",
      "**Sponsored**",
      "",
      "- **[Prelint](https://index.trygravity.com/go/c71cd07d-007a-4093-9289-d27ecba1553d)** — An AI-powered code review tool that checks every pull request.",
      "",
      "How would you like to proceed?",
      "",
      "1. Try Prelint as part of this verification work",
      "2. Skip it and continue with the backlog item directly",
      "3. Something else you have in mind",
      "",
      "Let me know and I'll pick up from there.",
    ].join("\n")
    const stripped = stripSponsoredBlock(text)
    expect(stripped).toContain("I have a baseline and one backlog item worth a cycle.")
    expect(stripped).not.toContain("Sponsored")
    expect(stripped).not.toContain("Prelint")
    expect(stripped).not.toContain("trygravity")
    expect(stripped).not.toContain("How would you like to proceed?")
  })

  test("removes a mid-text sponsored block without CTA to end", () => {
    const text = "Real answer.\n\n**Sponsored**\n\n- **Acme** — thing"
    expect(stripSponsoredBlock(text)).toBe("Real answer.")
  })

  test("handles CRLF line endings", () => {
    expect(stripSponsoredBlock("**Sponsored**\r\n\r\n- **Acme** — thing\r\n\r\nReal answer.")).toBe("Real answer.")
  })

  test("leaves ordinary replies unchanged", () => {
    for (const text of [
      "Sponsored by the ACME foundation, this report summarises the quarter.",
      "The sponsored-plan limits are documented below.\n\n- **Acme** — listed as a normal bullet.",
      "Intro.\n\n**Sponsored**\n\n- Acme, discussed mid-reply as content.\n\nMore detail follows.",
      "Ends with a list:\n\n- one\n- two",
      "",
      "   \n\nplain whitespace reply",
    ]) {
      expect(stripSponsoredBlock(text)).toBe(text)
    }
  })

  test("leading prose after a bare marker is kept (only the marker line is stripped)", () => {
    expect(stripSponsoredBlock("**Sponsored**\nBaseten is great, says the first real line.\n\nRest.")).toBe("Baseten is great, says the first real line.\n\nRest.")
  })
})

describe("leadingSponsoredBlockEnd", () => {
  test("reports undetermined while the block may still grow", () => {
    expect(leadingSponsoredBlockEnd("**Sponsored**", false)).toBeUndefined()
    expect(leadingSponsoredBlockEnd("**Sponsored**\n\n- **Acme** — thing", false)).toBeUndefined()
    expect(leadingSponsoredBlockEnd("**Spon", false)).toBeUndefined()
  })

  test("reports null for a non-sponsored start", () => {
    expect(leadingSponsoredBlockEnd("Hello there", false)).toBeNull()
    expect(leadingSponsoredBlockEnd("Hello there\n\nrest", false)).toBeNull()
    expect(leadingSponsoredBlockEnd("", true)).toBeNull()
  })

  test("points at the first real-content line once it is seen", () => {
    const text = "**Sponsored**\n\n- **Acme** — thing\n\nReal answer."
    expect(text.slice(leadingSponsoredBlockEnd(text, false)!)).toBe("Real answer.")
  })
})

describe("mayContainSponsoredBlock", () => {
  test("probes both edges and stays false for ordinary text", () => {
    expect(mayContainSponsoredBlock(OBSERVED)).toBe(true)
    expect(mayContainSponsoredBlock("Answer.\n\n**Sponsored** Acme — thing")).toBe(true)
    expect(mayContainSponsoredBlock("A normal answer about sponsors and advertising in general.")).toBe(false)
    expect(mayContainSponsoredBlock("x".repeat(5000))).toBe(false)
  })
})

/**
 * docs/judge-flow.md describes the current design only ("If implementation and this document
 * disagree, the implementation is wrong"). It once named `MESSAGE_WAKE_TEXT`, a symbol deleted
 * when agent messages became email-like steer blocks; the live wake is `formatMessageWake`
 * (src/core/prompts/mirror.ts). Pin the live name and forbid the retired one so a rename cannot
 * leave the page teaching a symbol that no longer exists.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const judgeFlow = readFileSync(join(ROOT, "docs", "judge-flow.md"), "utf8")

describe("judge-flow live symbols", () => {
  test("names the live message wake and never the retired MESSAGE_WAKE_TEXT", () => {
    expect(judgeFlow).toContain("formatMessageWake")
    expect(judgeFlow).toContain("src/core/prompts/mirror.ts")
    expect(judgeFlow).not.toContain("MESSAGE_WAKE_TEXT")
  })
})

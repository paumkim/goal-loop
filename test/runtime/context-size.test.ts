/**
 * The HUD context meter's token estimator. Ported verbatim from compactor.test.ts when boundary
 * compaction was removed: `estimateContextTokens` still feeds `contextSize`/`contextLimit` via the
 * controller's restored `estimateContext` dependency, so this coverage stays live.
 */
import { describe, expect, test } from "bun:test"
import { estimateContextTokens } from "../../src/core/judging/context-size.ts"

const assistant = (tokens?: Record<string, unknown>) => ({ type: "assistant", ...(tokens ? { tokens } : {}) })

describe("estimateContextTokens", () => {
  test("empty array returns undefined", () => {
    expect(estimateContextTokens([])).toBeUndefined()
  })

  test("assistant with full tokens returns input + cache read + cache write", () => {
    const messages = [assistant({ input: 1_000, output: 500, reasoning: 100, cache: { read: 250_000, write: 10_000 } })]
    expect(estimateContextTokens(messages)).toBe(261_000)
  })

  test("assistant missing tokens returns undefined", () => {
    expect(estimateContextTokens([assistant()])).toBeUndefined()
    expect(estimateContextTokens([assistant({ output: 10 })])).toBeUndefined()
    expect(estimateContextTokens([assistant({ cache: {} })])).toBeUndefined()
  })

  test("user and compaction messages are ignored; the last assistant wins", () => {
    const messages = [
      assistant({ input: 50, cache: { read: 50, write: 50 } }),
      { type: "user", text: "hi" },
      { type: "compaction", summary: "…" },
      assistant({ input: 2_000, cache: { read: 258_000, write: 0 } }),
      { type: "user", text: "again" },
    ]
    expect(estimateContextTokens(messages)).toBe(260_000)
  })

  test("missing cache fields are treated as zero", () => {
    expect(estimateContextTokens([assistant({ input: 1_000 })])).toBe(1_000)
    expect(estimateContextTokens([assistant({ input: 1_000, cache: { read: 500 } })])).toBe(1_500)
  })
})

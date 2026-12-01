/**
 * Unit tests for script/diag/model-switch.ts. Pure helpers only: no API calls and no
 * reads of the real OpenCode model catalog. These pin the model-reference forms the
 * CLI accepts and the top-level-tab selection used by `bun run model tabs <model>`.
 */
import { describe, expect, test } from "bun:test"
import {
  formatRef,
  parseModelRef,
  resolveModel,
  switchBody,
  topLevelTabs,
  type ModelCatalog,
  type SessionRef,
} from "../../script/diag/model-switch.ts"

const catalog: ModelCatalog = {
  recent: [
    { providerID: "opencode", modelID: "hy4-flash-free" },
    { providerID: "9router-go", modelID: "TokenHarbor-Free" },
    { providerID: "kilo", modelID: "nvidia/nemotron-3.5-super-vl:free" },
  ],
  variants: {
    "opencode/hy4-flash-free": "high",
    "9router-go/TokenHarbor-Free": "high",
  },
}

describe("parseModelRef", () => {
  test("parses an explicit provider/id", () => {
    expect(parseModelRef("opencode/hy4-flash-free")).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
    })
  })

  test("parses an explicit provider/id#variant", () => {
    expect(parseModelRef("opencode/hy4-flash-free#high")).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
      variant: "high",
    })
  })

  test("keeps slashes inside the model id", () => {
    expect(parseModelRef("kilo/nvidia/nemotron-3.5-super-vl:free")).toEqual({
      providerID: "kilo",
      id: "nvidia/nemotron-3.5-super-vl:free",
    })
  })

  test("rejects bare ids, empty input and empty variants", () => {
    expect(parseModelRef("hy4-flash-free")).toBeUndefined()
    expect(parseModelRef("")).toBeUndefined()
    expect(parseModelRef("opencode/hy4-flash-free#")).toBeUndefined()
    expect(parseModelRef("/hy4-flash-free")).toBeUndefined()
  })
})

describe("resolveModel", () => {
  test("prefers an explicit ref over the catalog", () => {
    expect(resolveModel("opencode/hy4-flash-free#low", catalog)).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
      variant: "low",
    })
  })

  test("applies the saved variant to an explicit provider/id without one", () => {
    expect(resolveModel("opencode/hy4-flash-free", catalog)).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
      variant: "high",
    })
  })

  test("resolves a bare model id and applies its saved variant", () => {
    expect(resolveModel("TokenHarbor-Free", catalog)).toEqual({
      providerID: "9router-go",
      id: "TokenHarbor-Free",
      variant: "high",
    })
  })

  test("resolves a provider/model pair by suffix", () => {
    expect(resolveModel("nemotron-3.5-super-vl:free", catalog)).toEqual({
      providerID: "kilo",
      id: "nvidia/nemotron-3.5-super-vl:free",
    })
  })

  test("returns undefined for unknown models", () => {
    expect(resolveModel("not-a-model", catalog)).toBeUndefined()
    expect(resolveModel("   ", catalog)).toBeUndefined()
  })
})

describe("switchBody", () => {
  test("wraps the ref in the session.switchModel request shape", () => {
    expect(switchBody({ providerID: "opencode", id: "hy4-flash-free", variant: "high" })).toBe(
      '{"model":{"providerID":"opencode","id":"hy4-flash-free","variant":"high"}}',
    )
  })
})

describe("topLevelTabs", () => {
  const cwd = "/home/pauk/Projects/goal-loop"
  const sessions: SessionRef[] = [
    { id: "tab-1", location: { directory: cwd } },
    { id: "child-1", parentID: "tab-1", location: { directory: cwd } },
    { id: "other-project", location: { directory: "/somewhere/else" } },
    { id: "no-location" },
  ]

  test("keeps only top-level sessions in the current project", () => {
    expect(topLevelTabs(sessions, cwd).map((session) => session.id)).toEqual(["tab-1"])
  })
})

describe("formatRef", () => {
  test("renders provider/id with an optional variant", () => {
    expect(formatRef({ providerID: "opencode", id: "hy4-flash-free" })).toBe("opencode/hy4-flash-free")
    expect(formatRef({ providerID: "opencode", id: "hy4-flash-free", variant: "high" })).toBe(
      "opencode/hy4-flash-free#high",
    )
  })
})

import { describe, expect, test } from "bun:test"
import type { ModelRef } from "../../src/core/foundation/types.ts"
import {
  activeMark,
  classifyWorkModelFailure,
  CREDIT_COOLDOWN_MS,
  EMPTY_MODEL_HEALTH,
  failureInfoOf,
  modelKey,
  noteModelFailure,
  noteModelSelected,
  noteModelSuccess,
  noteWakeSent,
  noteWakeSettled,
  parkWakes,
  pickReplacementModel,
  providerMarkKey,
  readWorkModelHealth,
  USAGE_COOLDOWN_MS,
} from "../../src/plugin/goal-loop/work-model.ts"

const model = (providerID: string, id: string): ModelRef => ({ providerID, id })

describe("classifyWorkModelFailure", () => {
  test("a bare rate limit is a model-scope second-strike failure", () => {
    const failure = classifyWorkModelFailure({ status: 429, message: "rate limit exceeded" })
    expect(failure).toMatchObject({ scope: "model", reason: "usage limit", immediate: false })
    expect(failure?.cooldownMs).toBe(USAGE_COOLDOWN_MS)
  })

  test("the provider's retry window is carried through", () => {
    expect(classifyWorkModelFailure({ status: 429, retryAfterMs: 90_000 })?.cooldownMs).toBe(90_000)
  })

  test("credit, auth and a missing model rotate at once", () => {
    expect(classifyWorkModelFailure({ status: 402, message: "insufficient credits" })).toMatchObject({ scope: "provider", reason: "credit balance", immediate: true })
    expect(classifyWorkModelFailure({ status: 401 })).toMatchObject({ scope: "provider", reason: "authentication failure", immediate: true })
    expect(classifyWorkModelFailure({ status: 404, message: "model not found" })).toMatchObject({ scope: "model", reason: "model unavailable", immediate: true })
  })

  test("transient, context and plain errors are not model failures", () => {
    expect(classifyWorkModelFailure({ message: "socket hang up" })).toBeUndefined()
    expect(classifyWorkModelFailure({ status: 500, message: "internal server error" })).toBeUndefined()
    expect(classifyWorkModelFailure({ message: "context length exceeded" })).toBeUndefined()
    expect(classifyWorkModelFailure({ message: "session not found" })).toBeUndefined()
    expect(classifyWorkModelFailure(undefined)).toBeUndefined()
  })

  test("an unknown thrown value folds into the provider shape", () => {
    expect(failureInfoOf("HTTP 429 too many requests")?.message).toBe("HTTP 429 too many requests")
    expect(failureInfoOf({ status: 402, message: "pay" })).toMatchObject({ status: 402, message: "pay" })
    expect(failureInfoOf(42)).toBeUndefined()
  })
})

describe("marks", () => {
  const now = 1_000_000

  test("a model mark and a provider mark both keep their entries out", () => {
    const marks = [
      { key: modelKey(model("p1", "m1")), scope: "model" as const, untilMs: now + 1, reason: "usage limit" },
      { key: providerMarkKey("p2"), scope: "provider" as const, untilMs: now + 1, reason: "credit balance" },
    ]
    expect(activeMark(marks, model("p1", "m1"), now)?.reason).toBe("usage limit")
    expect(activeMark(marks, model("p1", "m2"), now)).toBeUndefined()
    expect(activeMark(marks, model("p2", "anything"), now)?.reason).toBe("credit balance")
    expect(activeMark(marks, model("p1", "m1"), now + 1)).toBeUndefined()
  })
})

describe("pickReplacementModel", () => {
  const current = model("p1", "m1")
  const catalog = [
    { providerID: "p1", id: "m1", status: "active", enabled: true, tools: true },
    { providerID: "p1", id: "m2", status: "active", enabled: true, tools: true },
    { providerID: "p2", id: "m3", status: "beta", enabled: true, tools: true },
    { providerID: "p2", id: "m4", status: "active", enabled: false, tools: true },
    { providerID: "p3", id: "m5", status: "deprecated", enabled: true, tools: true },
    { providerID: "p3", id: "m6", status: "active", enabled: true, tools: false },
    { providerID: "p4", id: "m7", status: "active", enabled: true, tools: true },
  ]

  test("skips the current model, disabled, deprecated and tool-less entries", () => {
    const picked = pickReplacementModel({ current, models: catalog, marks: [], now: 0, preferOtherProvider: false })
    expect(picked).toBeDefined()
    expect(["p1/m2", "p2/m3", "p4/m7"]).toContain(modelKey(picked!))
  })

  test("stays on the provider when the model vanished", () => {
    expect(pickReplacementModel({ current, models: catalog, marks: [], now: 0, preferOtherProvider: false })).toEqual({ providerID: "p1", id: "m2" })
  })

  test("leaves the provider first when quota or credit may be account-wide", () => {
    expect(pickReplacementModel({ current, models: catalog, marks: [], now: 0, preferOtherProvider: true })).toEqual({ providerID: "p4", id: "m7" })
  })

  test("a marked model or provider is not offered", () => {
    const marks = [
      { key: modelKey(model("p2", "m3")), scope: "model" as const, untilMs: 10, reason: "usage limit" },
      { key: providerMarkKey("p4"), scope: "provider" as const, untilMs: 10, reason: "credit balance" },
    ]
    const picked = pickReplacementModel({ current, models: catalog, marks, now: 0, preferOtherProvider: true })
    expect(modelKey(picked!)).toBe("p1/m2")
  })

  test("nothing left is undefined, not a throw", () => {
    expect(pickReplacementModel({ current, models: [catalog[0]!], marks: [], now: 0, preferOtherProvider: false })).toBeUndefined()
    expect(pickReplacementModel({ current, models: [], marks: [], now: 0, preferOtherProvider: false })).toBeUndefined()
  })
})

describe("health transitions", () => {
  const now = 1_000_000
  const key = "p1/m1"
  const soft = { scope: "model" as const, reason: "usage limit", cooldownMs: USAGE_COOLDOWN_MS, immediate: false }

  test("a soft failure needs two strikes before it marks", () => {
    const sent = noteWakeSent(EMPTY_MODEL_HEALTH, key)
    const first = noteModelFailure(sent, key, soft, now)
    expect(first.marks).toHaveLength(0)
    expect(first.failureCount).toBe(1)
    const resent = noteWakeSent(first, key)
    const second = noteModelFailure(resent, key, soft, now)
    expect(second.marks).toHaveLength(1)
    expect(second.marks[0]).toMatchObject({ key, scope: "model", untilMs: now + USAGE_COOLDOWN_MS })
  })

  test("an unambiguous failure marks on the first strike, provider-scoped", () => {
    const sent = noteWakeSent(EMPTY_MODEL_HEALTH, key)
    const marked = noteModelFailure(sent, key, { scope: "provider", reason: "credit balance", cooldownMs: CREDIT_COOLDOWN_MS, immediate: true }, now)
    expect(marked.marks[0]).toMatchObject({ key: providerMarkKey("p1"), scope: "provider", untilMs: now + CREDIT_COOLDOWN_MS })
  })

  test("a different model starts the count over", () => {
    const sent = noteWakeSent(EMPTY_MODEL_HEALTH, key)
    const first = noteModelFailure(sent, key, soft, now)
    const other = noteWakeSent(first, "p1/m2")
    expect(other.failureCount).toBe(0)
    expect(noteModelFailure(other, "p1/m2", soft, now).failureCount).toBe(1)
  })

  test("settling without a model problem drops the pending attribution", () => {
    expect(noteWakeSettled(noteWakeSent(EMPTY_MODEL_HEALTH, key)).pendingWakeKey).toBeUndefined()
  })

  test("success clears the mark, the strike count and the park", () => {
    const marked = { ...noteWakeSent(EMPTY_MODEL_HEALTH, key), marks: [{ key, scope: "model" as const, untilMs: now + 1, reason: "usage limit" }], blockedUntilMs: now + 1, blockNotified: true }
    expect(noteModelSuccess(marked, key)).toEqual({ failureCount: 0, marks: [], blockedUntilMs: undefined, blockNotified: false })
  })

  test("selecting a model clears its own mark and the park, but not other models' marks", () => {
    const health = {
      failureCount: 2,
      failureModelKey: key,
      marks: [
        { key, scope: "model" as const, untilMs: now + 1, reason: "usage limit" },
        { key: "p9/m9", scope: "model" as const, untilMs: now + 1, reason: "usage limit" },
      ],
      blockedUntilMs: now + 1,
      blockNotified: true,
    }
    const adopted = noteModelSelected(health, model("p1", "m1"))
    expect(adopted.marks.map((mark) => mark.key)).toEqual(["p9/m9"])
    expect(adopted.failureCount).toBe(0)
    expect(adopted.blockedUntilMs).toBeUndefined()
  })

  test("park notifies once per block", () => {
    const first = parkWakes(EMPTY_MODEL_HEALTH, now + 1)
    expect(first.notify).toBe(true)
    expect(first.health.blockedUntilMs).toBe(now + 1)
    expect(parkWakes(first.health, now + 2).notify).toBe(false)
  })
})

describe("readWorkModelHealth", () => {
  test("round-trips a written record", () => {
    const health = {
      failureCount: 2,
      failureModelKey: "p1/m1",
      pendingWakeKey: "p1/m1",
      marks: [{ key: "p1/m1", scope: "model" as const, untilMs: 5, reason: "usage limit" }],
      blockedUntilMs: 6,
      blockNotified: true,
    }
    expect(readWorkModelHealth(JSON.parse(JSON.stringify(health)))).toEqual(health)
  })

  test("garbage reads as healthy instead of ending the loop", () => {
    expect(readWorkModelHealth(undefined)).toEqual(EMPTY_MODEL_HEALTH)
    expect(readWorkModelHealth("nope")).toEqual(EMPTY_MODEL_HEALTH)
    expect(readWorkModelHealth({ failureCount: -1, marks: "nope" })).toEqual(EMPTY_MODEL_HEALTH)
  })

  test("drops invalid marks and caps the list", () => {
    const marks = Array.from({ length: 150 }, (_, index) => ({ key: `p${index}/m`, scope: "model", untilMs: index, reason: "usage limit" }))
    marks.push({ key: "", scope: "model", untilMs: 1, reason: "bad" } as (typeof marks)[number])
    const health = readWorkModelHealth({ marks })
    expect(health.marks).toHaveLength(100)
    expect(health.marks.every((mark) => mark.key.length > 0)).toBe(true)
  })
})

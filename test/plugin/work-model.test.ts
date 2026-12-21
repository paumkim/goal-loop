import { describe, expect, test } from "bun:test"
import type { ModelRef } from "../../src/core/foundation/types.ts"
import {
  activeMark,
  adoptModel,
  beginWake,
  claimModelSwitchNote,
  classifyWorkModelFailure,
  confirmModel,
  CREDIT_COOLDOWN_MS,
  EMPTY_MODEL_HEALTH,
  failureInfoOf,
  modelKey,
  modelRefKey,
  modelSwitchNoteText,
  parkWakes,
  pickReplacementModel,
  providerMarkKey,
  readHealth,
  recordFailure,
  recordSelected,
  releaseModelSwitchNote,
  settleWake,
  syncSelectedModel,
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

  test("a huge finite provider retry window is clamped to the timer maximum, not honored verbatim", () => {
    // Mirrors the controller retry clamp (evaluation.ts): a provider wait past 2^31-1ms
    // would park the model/provider effectively forever via recordFailure's untilMs.
    expect(classifyWorkModelFailure({ status: 429, retryAfterMs: 1e308 })?.cooldownMs).toBe(2_147_483_647)
    expect(classifyWorkModelFailure({ status: 402, message: "insufficient credits", retryAfterMs: 3_000_000_000 })?.cooldownMs).toBe(2_147_483_647)
    expect(classifyWorkModelFailure({ status: 429, retryAfterMs: 604_800_000 })?.cooldownMs).toBe(604_800_000)
  })

  test("a non-finite or negative provider retry window falls back to the rule cooldown", () => {
    expect(classifyWorkModelFailure({ status: 429, retryAfterMs: Number.POSITIVE_INFINITY })?.cooldownMs).toBe(USAGE_COOLDOWN_MS)
    expect(classifyWorkModelFailure({ status: 429, retryAfterMs: -1 })?.cooldownMs).toBe(USAGE_COOLDOWN_MS)
    expect(classifyWorkModelFailure({ status: 402, message: "insufficient credits", retryAfterMs: Number.NaN })?.cooldownMs).toBe(CREDIT_COOLDOWN_MS)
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

  test("an array is not a record, even when it carries failure fields", () => {
    // The foundation isRecord excludes arrays, so an array no longer folds into FailureInfo.
    expect(failureInfoOf(Object.assign([], { status: 429, message: "rate limit" }))).toBeUndefined()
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

  test("an allowlist restricts candidates to the curated set", () => {
    const allowed = [model("p2", "m3")]
    expect(pickReplacementModel({ current, models: catalog, marks: [], now: 0, preferOtherProvider: false, allowedModels: allowed })).toEqual({ providerID: "p2", id: "m3" })
    // Allowed entries still have to be enabled, non-deprecated, tool-capable and unmarked.
    expect(pickReplacementModel({ current, models: catalog, marks: [], now: 0, preferOtherProvider: false, allowedModels: [model("p2", "m4"), model("p3", "m5"), model("p3", "m6")] })).toBeUndefined()
    // An empty allowlist is no restriction: the whole catalog stays available.
    expect(pickReplacementModel({ current, models: catalog, marks: [], now: 0, preferOtherProvider: false, allowedModels: [] })).toEqual({ providerID: "p1", id: "m2" })
  })

  test("an allowlist preserves the configured variant", () => {
    const allowed = [{ providerID: "p2", id: "m3", variant: "high" }]
    expect(pickReplacementModel({ current, models: catalog, marks: [], now: 0, preferOtherProvider: false, allowedModels: allowed })).toEqual(allowed[0])
  })
})

describe("health transitions", () => {
  const now = 1_000_000
  const key = "p1/m1"
  const soft = { scope: "model" as const, reason: "usage limit", cooldownMs: USAGE_COOLDOWN_MS, immediate: false }

  test("a soft failure needs two strikes before it marks", () => {
    const sent = beginWake(EMPTY_MODEL_HEALTH, key)
    const first = recordFailure(sent, key, soft, now)
    expect(first.marks).toHaveLength(0)
    expect(first.strikes).toBe(1)
    const resent = beginWake(first, key)
    const second = recordFailure(resent, key, soft, now)
    expect(second.marks).toHaveLength(1)
    expect(second.marks[0]).toMatchObject({ key, scope: "model", untilMs: now + USAGE_COOLDOWN_MS })
  })

  test("an unambiguous failure marks on the first strike, provider-scoped", () => {
    const sent = beginWake(EMPTY_MODEL_HEALTH, key)
    const marked = recordFailure(sent, key, { scope: "provider", reason: "credit balance", cooldownMs: CREDIT_COOLDOWN_MS, immediate: true }, now)
    expect(marked.marks[0]).toMatchObject({ key: providerMarkKey("p1"), scope: "provider", untilMs: now + CREDIT_COOLDOWN_MS })
  })

  test("a different model starts the count over", () => {
    const sent = beginWake(EMPTY_MODEL_HEALTH, key)
    const first = recordFailure(sent, key, soft, now)
    const other = beginWake(first, "p1/m2")
    expect(other.strikes).toBe(0)
    expect(recordFailure(other, "p1/m2", soft, now).strikes).toBe(1)
  })

  test("settling without a model problem drops the pending attribution", () => {
    expect(settleWake(beginWake(EMPTY_MODEL_HEALTH, key)).pendingKey).toBeUndefined()
  })

  test("success clears the mark, the strike count and the park", () => {
    const marked = { ...beginWake(EMPTY_MODEL_HEALTH, key), marks: [{ key, scope: "model" as const, untilMs: now + 1, reason: "usage limit" }], blockedUntilMs: now + 1, notified: true }
    expect(confirmModel(marked, key)).toEqual({ strikes: 0, marks: [], blockedUntilMs: undefined, notified: false })
  })

  test("selecting a model clears its own mark and the park, but not other models' marks", () => {
    const health = {
      strikes: 2,
      strikeKey: key,
      marks: [
        { key, scope: "model" as const, untilMs: now + 1, reason: "usage limit" },
        { key: "p9/m9", scope: "model" as const, untilMs: now + 1, reason: "usage limit" },
      ],
      blockedUntilMs: now + 1,
      notified: true,
    }
    const adopted = adoptModel(health, model("p1", "m1"))
    expect(adopted.marks.map((mark) => mark.key)).toEqual(["p9/m9"])
    expect(adopted.strikes).toBe(0)
    expect(adopted.blockedUntilMs).toBeUndefined()
  })

  test("adopting records the full selection, variant included", () => {
    expect(adoptModel(EMPTY_MODEL_HEALTH, { providerID: "p1", id: "m1", variant: "high" }).selectedRef).toBe("p1/m1#high")
    expect(adoptModel(EMPTY_MODEL_HEALTH, model("p1", "m1")).selectedRef).toBe("p1/m1")
    expect(modelRefKey({ providerID: "p1", id: "m1", variant: "low" })).toBe("p1/m1#low")
  })

  test("a variant-only change from the recorded selection starts the strike count over", () => {
    const health = { strikes: 1, strikeKey: "p1/m1", selectedRef: "p1/m1#low", marks: [{ key: "p1/m1", scope: "model" as const, untilMs: now + 1, reason: "usage limit" }] }
    const adopted = adoptModel(health, { providerID: "p1", id: "m1", variant: "high" })
    expect(adopted.strikes).toBe(0)
    expect(adopted.strikeKey).toBeUndefined()
    expect(adopted.selectedRef).toBe("p1/m1#high")
    expect(adopted.marks).toEqual([])
  })

  test("a first-sight record keeps the health it records over", () => {
    const health = { strikes: 1, strikeKey: "p1/m1", marks: [{ key: "p1/m1", scope: "model" as const, untilMs: now + 1, reason: "usage limit" }], blockedUntilMs: now + 1 }
    const recorded = recordSelected(health, model("p1", "m1"))
    expect(recorded.selectedRef).toBe("p1/m1")
    expect(recorded.strikes).toBe(1)
    expect(recorded.marks).toEqual(health.marks)
    expect(recorded.blockedUntilMs).toBe(now + 1)
    expect(recordSelected(recorded, model("p2", "m2"))).toBe(recorded)
  })

  test("syncing adopts a changed selection, records a first sight, and leaves a match untouched", () => {
    const recorded = recordSelected(EMPTY_MODEL_HEALTH, model("p1", "m1"))
    expect(syncSelectedModel(recorded, model("p1", "m1"))).toBe(recorded)
    const switched = syncSelectedModel(recorded, { providerID: "p1", id: "m1", variant: "high" })
    expect(switched.selectedRef).toBe("p1/m1#high")
    expect(syncSelectedModel(EMPTY_MODEL_HEALTH, model("p1", "m1")).selectedRef).toBe("p1/m1")
  })

  test("confirming a success keeps the recorded selection", () => {
    const health = { ...EMPTY_MODEL_HEALTH, selectedRef: "p1/m1#high" }
    expect(confirmModel(health, "p1/m1").selectedRef).toBe("p1/m1#high")
  })

  test("park records the block and that the user was told", () => {
    const first = parkWakes(EMPTY_MODEL_HEALTH, now + 1)
    expect(first).toMatchObject({ blockedUntilMs: now + 1, notified: true })
    expect(parkWakes(first, now + 2)).toMatchObject({ blockedUntilMs: now + 2, notified: true })
  })
})

describe("modelSwitchNoteText and its claim", () => {
  test("a model change names the full new ref, variant included", () => {
    expect(modelSwitchNoteText(model("p1", "m1"), model("p2", "m2"))).toBe("Switched model to p2/m2.")
    expect(modelSwitchNoteText(model("p1", "m1"), { providerID: "p2", id: "m2", variant: "high" })).toBe("Switched model to p2/m2#high.")
    expect(modelSwitchNoteText(undefined, model("p2", "m2"))).toBe("Switched model to p2/m2.")
  })

  test("a variant-only change names the variant, including clearing it back to default", () => {
    expect(modelSwitchNoteText(model("p1", "m1"), { providerID: "p1", id: "m1", variant: "high" })).toBe("Switched variant to high.")
    expect(modelSwitchNoteText({ providerID: "p1", id: "m1", variant: "high" }, model("p1", "m1"))).toBe("Switched variant to default.")
  })

  test("re-selecting the same ref is no switch", () => {
    expect(modelSwitchNoteText(model("p1", "m1"), model("p1", "m1"))).toBeUndefined()
    expect(modelSwitchNoteText({ providerID: "p1", id: "m1", variant: "high" }, { providerID: "p1", id: "m1", variant: "high" })).toBeUndefined()
  })

  test("one switch is claimed once; releasing a failed switch lets a real one claim again", () => {
    const next = model("p9", "m9")
    expect(claimModelSwitchNote("ses_claim", model("p8", "m8"), next)).toBe(true)
    expect(claimModelSwitchNote("ses_claim", model("p8", "m8"), next)).toBe(false)
    expect(claimModelSwitchNote("ses_claim", model("p8", "m8"), model("p9", "m10"))).toBe(true)
    releaseModelSwitchNote("ses_claim", model("p8", "m8"), next)
    expect(claimModelSwitchNote("ses_claim", model("p8", "m8"), next)).toBe(true)
  })

  test("claims live in the shared Symbol.for registry, so duplicate module copies dedupe", () => {
    const shared = (globalThis as Record<symbol, Set<string> | undefined>)[Symbol.for("goal-loop.model-switch-note-claims")]
    expect(shared).toBeInstanceOf(Set)
    const next = model("p9", "m11")
    expect(claimModelSwitchNote("ses_shared", model("p8", "m8"), next)).toBe(true)
    expect(shared?.has("ses_shared|p8/m8|p9/m11")).toBe(true)
    // A second module copy claims through the same set: the switch is already taken.
    expect(claimModelSwitchNote("ses_shared", model("p8", "m8"), next)).toBe(false)
    releaseModelSwitchNote("ses_shared", model("p8", "m8"), next)
    expect(shared?.has("ses_shared|p8/m8|p9/m11")).toBe(false)
  })
})

describe("readHealth", () => {
  test("round-trips a written record", () => {
    const health = {
      strikes: 2,
      strikeKey: "p1/m1",
      pendingKey: "p1/m1",
      marks: [{ key: "p1/m1", scope: "model" as const, untilMs: 5, reason: "usage limit" }],
      blockedUntilMs: 6,
      notified: true,
      selectedRef: "p1/m1#high",
    }
    expect(readHealth(JSON.parse(JSON.stringify(health)))).toEqual(health)
    expect(readHealth({ selectedRef: 42 }).selectedRef).toBeUndefined()
  })

  test("garbage reads as healthy instead of ending the loop", () => {
    expect(readHealth(undefined)).toEqual(EMPTY_MODEL_HEALTH)
    expect(readHealth("nope")).toEqual(EMPTY_MODEL_HEALTH)
    expect(readHealth({ strikes: -1, marks: "nope" })).toEqual(EMPTY_MODEL_HEALTH)
  })

  test("a revoked marks carrier reads as no marks instead of throwing", () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    expect(readHealth({ marks: handle.proxy }).marks).toEqual([])
  })

  test("drops invalid marks and caps the list", () => {
    const marks = Array.from({ length: 150 }, (_, index) => ({ key: `p${index}/m`, scope: "model", untilMs: index, reason: "usage limit" }))
    marks.push({ key: "", scope: "model", untilMs: 1, reason: "bad" } as (typeof marks)[number])
    const health = readHealth({ marks })
    expect(health.marks).toHaveLength(100)
    expect(health.marks.every((mark) => mark.key.length > 0)).toBe(true)
  })
})

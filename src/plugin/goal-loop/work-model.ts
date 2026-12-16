/**
 * Model health for the work-loop wake.
 *
 * The wake used to be model-blind: a model that hit its daily limit kept receiving wakes it
 * could never run, and nothing told the user. This keeps a small durable record per armed
 * session instead: a failure is attributed only to a wake we sent; a bare rate limit gets a
 * second strike while credit/auth/model-gone rotate at once; a marked model is replaced from
 * the live catalog before the next wake; nothing usable parks the wake with one notice. A
 * model selected by the user clears its own mark, so a manual switch always wins.
 */
import { isArray, isRecord } from "../../core/foundation/record.ts"
import type { FailureInfo, ModelRef } from "../../core/foundation/types.ts"
import { classifyFailure } from "../../core/provider/classify.ts"

export const USAGE_COOLDOWN_MS = 15 * 60_000
export const CREDIT_COOLDOWN_MS = 60 * 60_000
export const MODEL_GONE_COOLDOWN_MS = 24 * 60 * 60_000
export const SWITCH_FAIL_COOLDOWN_MS = 15 * 60_000
/** Longest park between catalog re-checks while everything is cooling down. */
export const PARK_RECHECK_MS = 15 * 60_000

export type WorkModelScope = "model" | "provider"

/** One model or provider kept out of rotation until `untilMs`, with the reason shown to the user. */
export interface WorkModelMark {
  readonly key: string
  readonly scope: WorkModelScope
  readonly untilMs: number
  readonly reason: string
}

/** Durable per-session model health, stored beside the work arm. */
export interface WorkModelHealth {
  /** Consecutive failures on `strikeKey`; a different model starts over. */
  readonly strikes: number
  readonly strikeKey?: string
  /** Model of the wake awaiting its turn's terminal event, for failure attribution. */
  readonly pendingKey?: string
  readonly marks: readonly WorkModelMark[]
  /** No wake before this time (all candidates cooling down or catalog unreadable). */
  readonly blockedUntilMs?: number
  /** The park notice was already shown for this block. */
  readonly notified?: boolean
  /** Full ref (`provider/id#variant`) of the last adopted selection; a live-model change from it is a manual switch. */
  readonly selectedRef?: string
}

export const EMPTY_MODEL_HEALTH: WorkModelHealth = { strikes: 0, marks: [] }

export const modelKey = (ref: { readonly providerID: string; readonly id: string }): string => `${ref.providerID}/${ref.id}`
/** Full selection key including variant: a variant-only change is a different selection. */
export const modelRefKey = (ref: ModelRef): string => `${modelKey(ref)}${ref.variant ? `#${ref.variant}` : ""}`
export const providerMarkKey = (providerID: string): string => `provider:${providerID}`
const providerOf = (key: string): string => (key.includes("/") ? key.slice(0, key.indexOf("/")) : key)

/** The catalog entry shape the rotation needs; narrower than the host's model info. */
export interface WorkModelInfo {
  readonly providerID: string
  readonly id: string
  readonly status?: string
  readonly enabled?: boolean
  /** A work cycle calls tools, so a model without tool support is not a candidate. */
  readonly tools?: boolean
}

/** What a wake failure says about the model that carried it. */
export interface WorkModelFailure {
  readonly scope: WorkModelScope
  readonly reason: string
  readonly cooldownMs: number
  /** Unambiguous (credit, auth, model gone): rotate on the first strike. */
  readonly immediate: boolean
}

/** Failure classes worth rotating a model for; keys are the shared classifier's labels. */
const FAILURE_RULES: Readonly<Record<string, Omit<WorkModelFailure, "cooldownMs"> & { readonly fallbackMs: number }>> = {
  "rate or usage limit": { scope: "model", reason: "usage limit", fallbackMs: USAGE_COOLDOWN_MS, immediate: false },
  "credit balance exhausted": { scope: "provider", reason: "credit balance", fallbackMs: CREDIT_COOLDOWN_MS, immediate: true },
  "model not available": { scope: "model", reason: "model unavailable", fallbackMs: MODEL_GONE_COOLDOWN_MS, immediate: true },
  "authentication failure": { scope: "provider", reason: "authentication failure", fallbackMs: CREDIT_COOLDOWN_MS, immediate: true },
}

/** Classify a failed turn or send; reuses the controller's provider classifier so both agree on quota. */
export function classifyWorkModelFailure(error: FailureInfo | undefined): WorkModelFailure | undefined {
  const { label, retryAfterMs } = classifyFailure(error)
  const rule = FAILURE_RULES[label]
  if (!rule) return undefined
  // Clamp the provider window to the timer maximum, mirroring the controller retry clamp
  // (evaluation.ts): the signal accepts any finite wait, and an unbounded one would park
  // this model/provider effectively forever via recordFailure's untilMs.
  return { scope: rule.scope, reason: rule.reason, immediate: rule.immediate, cooldownMs: retryAfterMs === undefined ? rule.fallbackMs : Math.min(retryAfterMs, 2_147_483_647) }
}

/** Fold an unknown thrown value into the provider shape the classifier reads. */
export function failureInfoOf(error: unknown): FailureInfo | undefined {
  // A host error object already carries message/status/code/retryAfterMs; the classifier
  // reads them structurally and ignores anything else, so no field-by-field copy is needed.
  return typeof error === "string" ? { message: error } : isRecord(error) ? (error as FailureInfo) : undefined
}

/** The live mark keeping `ref` out of rotation, if any. */
export function activeMark(marks: readonly WorkModelMark[], ref: ModelRef, now: number): WorkModelMark | undefined {
  const key = modelKey(ref)
  const provider = providerMarkKey(ref.providerID)
  return marks.find((mark) => mark.untilMs > now && (mark.key === key || mark.key === provider))
}

/**
 * Pick the next model to run the wake on: enabled, non-deprecated, tool-capable, not cooling
 * down. When `allowedModels` is non-empty only those models are candidates (the user's curated
 * set), so a working-but-wrong model is never auto-selected. Quota/credit may be account-wide,
 * so they prefer another provider; a vanished model prefers its own provider, where the rest
 * of the catalog is usually still fine.
 */
export function pickReplacementModel(input: {
  readonly current: ModelRef
  readonly models: readonly WorkModelInfo[]
  readonly marks: readonly WorkModelMark[]
  readonly now: number
  readonly preferOtherProvider: boolean
  /** Restrict candidates to these models; empty/absent allows the whole catalog. */
  readonly allowedModels?: readonly ModelRef[]
}): ModelRef | undefined {
  const currentKey = modelKey(input.current)
  const allowedKeys = new Set((input.allowedModels ?? []).map(modelKey))
  const models = allowedKeys.size > 0 ? input.models.filter((model) => allowedKeys.has(modelKey(model))) : input.models
  const seen = new Set<string>()
  const candidates: Array<{ readonly model: WorkModelInfo; readonly index: number }> = []
  models.forEach((model, index) => {
    const key = modelKey(model)
    if (key === currentKey || seen.has(key)) return
    seen.add(key)
    if (model.enabled === false || model.status === "deprecated" || model.tools === false) return
    if (activeMark(input.marks, model, input.now)) return
    candidates.push({ model, index })
  })
  const providerRank = (model: WorkModelInfo): number => {
    const same = model.providerID === input.current.providerID
    return input.preferOtherProvider ? (same ? 1 : 0) : same ? 0 : 1
  }
  const statusRank = (model: WorkModelInfo): number => (model.status === "active" ? 0 : model.status === "beta" ? 1 : model.status === "alpha" ? 2 : 3)
  candidates.sort((a, b) => providerRank(a.model) - providerRank(b.model) || statusRank(a.model) - statusRank(b.model) || a.index - b.index)
  const chosen = candidates[0]
  return chosen ? { providerID: chosen.model.providerID, id: chosen.model.id } : undefined
}

/** A wake was sent on `key`: it becomes the model a later failure is attributed to. */
export function beginWake(health: WorkModelHealth, key: string): WorkModelHealth {
  return { ...health, pendingKey: key, strikeKey: key, strikes: health.strikeKey === key ? health.strikes : 0 }
}

/**
 * Record a failure for `key`: mark on the second strike for a bare rate limit, at once for an
 * unambiguous error. The pending attribution is consumed either way.
 */
export function recordFailure(health: WorkModelHealth, key: string, failure: WorkModelFailure, now: number): WorkModelHealth {
  const strikes = health.strikeKey === key ? health.strikes + 1 : 1
  const markKey = failure.scope === "provider" ? providerMarkKey(providerOf(key)) : key
  const mark: WorkModelMark = { key: markKey, scope: failure.scope, untilMs: now + failure.cooldownMs, reason: failure.reason }
  const marks = failure.immediate || strikes >= 2 ? [...health.marks.filter((existing) => existing.key !== markKey), mark] : health.marks
  return { ...health, strikes, strikeKey: key, pendingKey: undefined, marks }
}

/** The turn ended without a model problem (interrupt or an unrelated error): drop the attribution. */
export function settleWake(health: WorkModelHealth): WorkModelHealth {
  return health.pendingKey === undefined ? health : { ...health, pendingKey: undefined }
}

/** A wake succeeded on `key` (or the last failed one did): that model is proven usable again. */
export function confirmModel(health: WorkModelHealth, key: string | undefined): WorkModelHealth {
  const marks = key ? health.marks.filter((mark) => mark.key !== key && mark.key !== providerMarkKey(providerOf(key))) : health.marks
  return { strikes: 0, marks, blockedUntilMs: undefined, notified: false, ...(health.selectedRef !== undefined ? { selectedRef: health.selectedRef } : {}) }
}

/** A model was selected (manual switch or our rotation): that choice starts clean and unparks. */
export function adoptModel(health: WorkModelHealth, ref: ModelRef): WorkModelHealth {
  const key = modelKey(ref)
  const refKey = modelRefKey(ref)
  // A different recorded selection (model or variant) starts clean, like re-selecting the struck model.
  const changed = health.selectedRef !== undefined && health.selectedRef !== refKey
  const fresh = changed || health.strikeKey === key
  return {
    ...health,
    selectedRef: refKey,
    strikes: fresh ? 0 : health.strikes,
    ...(fresh ? { strikeKey: undefined } : {}),
    marks: health.marks.filter((mark) => mark.key !== key && mark.key !== providerMarkKey(ref.providerID)),
    blockedUntilMs: undefined,
    notified: false,
  }
}

/** Record the live selection without clearing health: a first sight has no proven change to adopt. */
export function recordSelected(health: WorkModelHealth, ref: ModelRef): WorkModelHealth {
  return health.selectedRef === undefined ? { ...health, selectedRef: modelRefKey(ref) } : health
}

/**
 * Sync health with the live selection: adopt a changed selection (model or variant), record a
 * first sight, or return the same health unchanged when the live model is the recorded one.
 */
export function syncSelectedModel(health: WorkModelHealth, ref: ModelRef): WorkModelHealth {
  if (health.selectedRef === undefined) return recordSelected(health, ref)
  return health.selectedRef === modelRefKey(ref) ? health : adoptModel(health, ref)
}

/**
 * The transcript note for a selection change, in the host divider's own words: a variant-only
 * change names the variant, any other change names the full new ref. Re-selecting the same ref
 * is no switch and reads as undefined.
 */
export function modelSwitchNoteText(previous: ModelRef | undefined, model: ModelRef): string | undefined {
  if (previous && modelRefKey(previous) === modelRefKey(model)) return undefined
  if (previous && modelKey(previous) === modelKey(model)) return `Switched variant to ${model.variant ?? "default"}.`
  return `Switched model to ${modelRefKey(model)}.`
}

// Several plugin instances share one host and one event stream, so a switch reaches every
// instance — and the host may load this module more than once in one process (global config
// plus project config), each copy with its own module scope. The claim set therefore lives in
// a Symbol.for registry on globalThis, shared by every copy: first instance wins, process-wide.
// Bounded FIFO like the message-wake claims: an evicted claim can at worst repeat one note.
const NOTE_CLAIM_LIMIT = 5_000
const NOTE_CLAIMS_KEY = Symbol.for("goal-loop.model-switch-note-claims")
const claimedSwitchNotes: Set<string> = ((globalThis as Record<symbol, Set<string> | undefined>)[NOTE_CLAIMS_KEY] ??= new Set<string>())
const switchNoteKey = (sessionID: string, previous: ModelRef | undefined, model: ModelRef): string =>
  `${sessionID}|${previous ? modelRefKey(previous) : ""}|${modelRefKey(model)}`

/** Claim the right to show this switch's transcript note; false when another instance (or a replay) already did. */
export function claimModelSwitchNote(sessionID: string, previous: ModelRef | undefined, model: ModelRef): boolean {
  const key = switchNoteKey(sessionID, previous, model)
  if (claimedSwitchNotes.has(key)) return false
  claimedSwitchNotes.add(key)
  if (claimedSwitchNotes.size > NOTE_CLAIM_LIMIT) {
    const oldest = claimedSwitchNotes.values().next().value
    if (oldest !== undefined) claimedSwitchNotes.delete(oldest)
  }
  return true
}

/** Give a claim back (a rotation switch that failed): the selection never changed, so a later real switch must still note. */
export function releaseModelSwitchNote(sessionID: string, previous: ModelRef | undefined, model: ModelRef): void {
  claimedSwitchNotes.delete(switchNoteKey(sessionID, previous, model))
}

/** Park wakes until `untilMs`; `health.notified` says whether the user already heard about it. */
export function parkWakes(health: WorkModelHealth, untilMs: number): WorkModelHealth {
  return { ...health, blockedUntilMs: untilMs, notified: true }
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0
/** Marks are catalog-sized; the cap keeps a corrupt record from growing storage without bound. */
const MAX_MARKS = 100

/**
 * Read persisted health. Invalid health never disarms the loop: the arm outranks this cache, so
 * garbage reads as healthy and is re-learned (two strikes then a park).
 */
export function readHealth(value: unknown): WorkModelHealth {
  if (!isRecord(value)) return EMPTY_MODEL_HEALTH
  const marks: WorkModelMark[] = []
  for (const entry of isArray(value.marks) ? value.marks.slice(0, MAX_MARKS) : []) {
    if (!isRecord(entry) || !text(entry.key) || (entry.scope !== "model" && entry.scope !== "provider") || !finite(entry.untilMs) || !text(entry.reason)) continue
    marks.push({ key: entry.key, scope: entry.scope, untilMs: entry.untilMs, reason: entry.reason })
  }
  return {
    strikes: finite(value.strikes) && value.strikes >= 0 ? Math.trunc(value.strikes) : 0,
    ...(text(value.strikeKey) ? { strikeKey: value.strikeKey } : {}),
    ...(text(value.pendingKey) ? { pendingKey: value.pendingKey } : {}),
    marks,
    ...(finite(value.blockedUntilMs) ? { blockedUntilMs: value.blockedUntilMs } : {}),
    ...(value.notified === true ? { notified: true } : {}),
    ...(text(value.selectedRef) ? { selectedRef: value.selectedRef } : {}),
  }
}

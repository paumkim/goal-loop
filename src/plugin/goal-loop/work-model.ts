/**
 * Model health for the work-loop wake.
 *
 * The wake used to be model-blind: it re-sent the cycle prompt to whatever model the tab last
 * used, so a model that hit its daily limit (or whose account ran out of credit) kept receiving
 * wakes it could never run. Nothing rotated and nothing told the user.
 *
 * This module keeps a small, durable health record per armed session instead:
 *   - a failure is attributed only to a wake we actually sent (`pendingWakeKey`);
 *   - a bare rate limit gets a second strike, while unambiguous errors (credit, auth, model
 *     gone) rotate at once;
 *   - a marked model is replaced from the live catalog before the next wake;
 *   - when nothing usable is left the wake is parked (with one notice) instead of hammering.
 *
 * The session's model is the single source of truth: selecting a model clears its mark, so a
 * manual switch always wins over this record.
 */
import type { FailureInfo, ModelRef } from "../../core/foundation/types.ts"
import { classifyFailure } from "../../core/provider/classify.ts"

/** A rate limit with no provider window: re-check the same model after this. */
export const USAGE_COOLDOWN_MS = 15 * 60_000
/** Credit/auth failures are account-level; leave the provider alone for this long. */
export const CREDIT_COOLDOWN_MS = 60 * 60_000
/** A model the catalog no longer serves stays out until the catalog proves otherwise. */
export const MODEL_GONE_COOLDOWN_MS = 24 * 60 * 60_000
/** A switch that the host refused is retried on another candidate after this. */
export const SWITCH_FAIL_COOLDOWN_MS = 15 * 60_000
/** Longest park between catalog re-checks while every candidate is cooling down. */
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
  /** Consecutive failures attributed to `failureModelKey`; a different model starts over. */
  readonly failureCount: number
  readonly failureModelKey?: string
  /** Model of the wake currently awaiting its turn's terminal event, for failure attribution. */
  readonly pendingWakeKey?: string
  readonly marks: readonly WorkModelMark[]
  /** No wake is attempted before this time (all candidates cooling down, or no catalog). */
  readonly blockedUntilMs?: number
  /** The park notice was already shown for the current block. */
  readonly blockNotified?: boolean
}

export const EMPTY_MODEL_HEALTH: WorkModelHealth = { failureCount: 0, marks: [] }

/** Stable identity of a model in marks and in the wake record. */
export function modelKey(ref: { readonly providerID: string; readonly id: string }): string {
  return `${ref.providerID}/${ref.id}`
}

/** Provider-scope marks are prefixed so a provider id can never collide with a model key. */
export function providerMarkKey(providerID: string): string {
  return `provider:${providerID}`
}

/** The provider part of a model key; model ids may contain further slashes, so split at the first. */
function providerOfModelKey(key: string): string {
  const slash = key.indexOf("/")
  return slash < 0 ? key : key.slice(0, slash)
}

/** The catalog entry shape the rotation needs; narrower than the host's Model.Info. */
export interface WorkModelInfo {
  readonly providerID: string
  readonly id: string
  readonly status?: string
  readonly enabled?: boolean
  /** False when the model cannot call tools: a work cycle is tool work, so it is not a candidate. */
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

/**
 * Classify a failed turn or send for model rotation. Reuses the controller's provider
 * classifier so both paths agree on what a quota is; transient network/5xx, context overflow
 * and plain errors stay out (another model cannot fix them).
 */
export function classifyWorkModelFailure(error: FailureInfo | undefined): WorkModelFailure | undefined {
  const classified = classifyFailure(error)
  const retryAfter = classified.retryAfterMs
  switch (classified.label) {
    case "rate or usage limit":
      return { scope: "model", reason: "usage limit", cooldownMs: retryAfter ?? USAGE_COOLDOWN_MS, immediate: false }
    case "credit balance exhausted":
      return { scope: "provider", reason: "credit balance", cooldownMs: retryAfter ?? CREDIT_COOLDOWN_MS, immediate: true }
    case "model not available":
      return { scope: "model", reason: "model unavailable", cooldownMs: retryAfter ?? MODEL_GONE_COOLDOWN_MS, immediate: true }
    case "authentication failure":
      return { scope: "provider", reason: "authentication failure", cooldownMs: retryAfter ?? CREDIT_COOLDOWN_MS, immediate: true }
    default:
      return undefined
  }
}

/** Fold an unknown thrown value into the provider shape the classifier reads. */
export function failureInfoOf(error: unknown): FailureInfo | undefined {
  if (typeof error === "string") return { message: error }
  if (typeof error !== "object" || error === null) return undefined
  const record = error as { type?: unknown; message?: unknown; status?: unknown; code?: unknown; retryAfterMs?: unknown }
  return {
    ...(typeof record.type === "string" ? { type: record.type } : {}),
    ...(typeof record.message === "string" ? { message: record.message } : {}),
    ...(typeof record.status === "number" ? { status: record.status } : {}),
    ...(typeof record.code === "string" ? { code: record.code } : {}),
    ...(typeof record.retryAfterMs === "number" ? { retryAfterMs: record.retryAfterMs } : {}),
    raw: error,
  }
}

/** The live mark keeping `ref` out of rotation, if any. */
export function activeMark(marks: readonly WorkModelMark[], ref: ModelRef, now: number): WorkModelMark | undefined {
  const key = modelKey(ref)
  const provider = providerMarkKey(ref.providerID)
  return marks.find((mark) => mark.untilMs > now && (mark.key === key || mark.key === provider))
}

/**
 * Pick the next model to run the wake on: an enabled, non-deprecated, tool-capable catalog
 * entry that is not cooling down. Quota/credit failures prefer another provider (the limit may
 * be account-wide); a missing model prefers the same provider (the rest of it may be fine).
 */
export function pickReplacementModel(input: {
  readonly current: ModelRef
  readonly models: readonly WorkModelInfo[]
  readonly marks: readonly WorkModelMark[]
  readonly now: number
  readonly preferOtherProvider: boolean
}): ModelRef | undefined {
  const currentKey = modelKey(input.current)
  const seen = new Set<string>()
  const candidates: Array<{ readonly model: WorkModelInfo; readonly index: number }> = []
  input.models.forEach((model, index) => {
    const key = modelKey(model)
    if (key === currentKey || seen.has(key)) return
    seen.add(key)
    if (model.enabled === false || model.status === "deprecated" || model.tools === false) return
    if (activeMark(input.marks, model, input.now)) return
    candidates.push({ model, index })
  })
  const providerRank = (model: WorkModelInfo): number => {
    const sameProvider = model.providerID === input.current.providerID
    if (input.preferOtherProvider) return sameProvider ? 1 : 0
    return sameProvider ? 0 : 1
  }
  const statusRank = (model: WorkModelInfo): number =>
    model.status === "active" ? 0 : model.status === "beta" ? 1 : model.status === "alpha" ? 2 : 3
  candidates.sort(
    (a, b) =>
      providerRank(a.model) - providerRank(b.model) ||
      statusRank(a.model) - statusRank(b.model) ||
      a.index - b.index,
  )
  const chosen = candidates[0]
  return chosen ? { providerID: chosen.model.providerID, id: chosen.model.id } : undefined
}

/** Add (or extend) one mark, keeping at most one mark per key. */
function withMark(marks: readonly WorkModelMark[], mark: WorkModelMark): WorkModelMark[] {
  const existing = marks.find((candidate) => candidate.key === mark.key)
  if (!existing) return [...marks, mark]
  return marks.map((candidate) =>
    candidate.key === mark.key
      ? { ...candidate, untilMs: Math.max(candidate.untilMs, mark.untilMs), reason: mark.reason, scope: mark.scope }
      : candidate,
  )
}

/** A wake was just sent on `key`: it becomes the model a later failure is attributed to. */
export function noteWakeSent(health: WorkModelHealth, key: string): WorkModelHealth {
  return {
    ...health,
    pendingWakeKey: key,
    failureModelKey: key,
    // Keep the strike count across retries on the same model; a new model starts clean.
    failureCount: health.failureModelKey === key ? health.failureCount : 0,
  }
}

/**
 * Record a failure for `key`. The mark lands on the second strike for a bare rate limit and
 * immediately for unambiguous errors. `pendingWakeKey` is consumed: the turn that owned it ended.
 */
export function noteModelFailure(health: WorkModelHealth, key: string, failure: WorkModelFailure, now: number): WorkModelHealth {
  const count = health.failureModelKey === key ? health.failureCount + 1 : 1
  const shouldMark = failure.immediate || count >= 2
  const markKey = failure.scope === "provider" ? providerMarkKey(providerOfModelKey(key)) : key
  const marks = shouldMark
    ? withMark(health.marks, { key: markKey, scope: failure.scope, untilMs: now + failure.cooldownMs, reason: failure.reason })
    : health.marks
  return { ...health, failureCount: count, failureModelKey: key, pendingWakeKey: undefined, marks }
}

/** A turn settled without a model problem (success, interrupt, or an unrelated error): drop the pending attribution. */
export function noteWakeSettled(health: WorkModelHealth): WorkModelHealth {
  return health.pendingWakeKey === undefined ? health : { ...health, pendingWakeKey: undefined }
}

/** A wake succeeded on `key`: the model (and its provider) are proven usable again. */
export function noteModelSuccess(health: WorkModelHealth, key: string | undefined): WorkModelHealth {
  const marks = key
    ? health.marks.filter((mark) => mark.key !== key && mark.key !== providerMarkKey(providerOfModelKey(key)))
    : health.marks
  return { failureCount: 0, marks, blockedUntilMs: undefined, blockNotified: false }
}

/** The session's model was selected (user switch or our own rotation): that choice starts clean. */
export function noteModelSelected(health: WorkModelHealth, ref: ModelRef): WorkModelHealth {
  const key = modelKey(ref)
  const marks = health.marks.filter((mark) => mark.key !== key && mark.key !== providerMarkKey(ref.providerID))
  return {
    ...health,
    failureCount: health.failureModelKey === key ? 0 : health.failureCount,
    ...(health.failureModelKey === key ? { failureModelKey: undefined } : {}),
    marks,
    blockedUntilMs: undefined,
    blockNotified: false,
  }
}

/** Park wakes until `untilMs`; `notify` says whether this is the first notice for the block. */
export function parkWakes(health: WorkModelHealth, untilMs: number): { readonly health: WorkModelHealth; readonly notify: boolean } {
  const notify = health.blockNotified !== true
  return { health: { ...health, blockedUntilMs: untilMs, blockNotified: true }, notify }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const nonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length > 0

/** Marks are catalog-sized; a cap keeps a corrupt record from growing storage without bound. */
const MAX_MARKS = 100

/**
 * Read the persisted health. Invalid health never disarms the loop: the arm outranks this
 * cache, so garbage reads as "healthy" and is re-learned (two strikes then a park).
 */
export function readWorkModelHealth(value: unknown): WorkModelHealth {
  if (!isRecord(value)) return EMPTY_MODEL_HEALTH
  const marks: WorkModelMark[] = []
  if (Array.isArray(value.marks)) {
    for (const entry of value.marks.slice(0, MAX_MARKS)) {
      if (!isRecord(entry)) continue
      const scope = entry.scope
      if (!nonEmptyString(entry.key) || (scope !== "model" && scope !== "provider") || !finiteNumber(entry.untilMs) || !nonEmptyString(entry.reason)) continue
      marks.push({ key: entry.key, scope, untilMs: entry.untilMs, reason: entry.reason })
    }
  }
  return {
    failureCount: finiteNumber(value.failureCount) && value.failureCount >= 0 ? Math.trunc(value.failureCount) : 0,
    ...(nonEmptyString(value.failureModelKey) ? { failureModelKey: value.failureModelKey } : {}),
    ...(nonEmptyString(value.pendingWakeKey) ? { pendingWakeKey: value.pendingWakeKey } : {}),
    marks,
    ...(finiteNumber(value.blockedUntilMs) ? { blockedUntilMs: value.blockedUntilMs } : {}),
    ...(value.blockNotified === true ? { blockNotified: true } : {}),
  }
}

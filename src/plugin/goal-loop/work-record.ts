/**
 * Durable work-arm record: the persisted shape under `work/v1/<sessionID>` and its parser.
 *
 * Split out of `work-watcher.ts` so the watcher stays under the source-size ratchet; the
 * record format is a storage contract of its own (older records must keep parsing).
 */
import { isSessionId } from "../../core/coordinator/coordinator-wait.ts"
import { isArray, isRecord } from "../../core/foundation/record.ts"
import { readHealth, type WorkModelHealth } from "./work-model.ts"
import { mergeReportKeyHistories, rememberReportKey, WORK_REPORT_KEY_HISTORY_LIMIT } from "./work-report-keys.ts"

export const RECORD_PREFIX = "work/v1/"

export const keyFor = (sessionID: string): string => `${RECORD_PREFIX}${sessionID}`

export const versionedKeyFor = (sessionID: string, armId: string): string => `${RECORD_PREFIX}${sessionID}/${armId}`

export function isArmId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160 && !value.includes("/")
}

export interface WorkWatchRecord {
  version: 1
  sessionID: string
  /** Unique arm generation; versioned keys and stop intents use it to fence stale writers. */
  armId?: string
  /** Logical arm order, allocated independently of the HUD's wall-clock uptime. */
  armOrder?: number
  reportSeen: boolean
  idleSinceMs?: number
  armedAtMs: number
  /** Empty-belt rotation index: the next wake's BELT step. Absent in pre-rotation records (reads as 0). */
  stepIndex?: number
  /** Durable model health. Absent in pre-adaptation records (reads as healthy). */
  modelHealth?: WorkModelHealth
  /** Consecutive exhausted-hunt reports; absent in older records (reads as zero). */
  exhaustedStreak?: number
  /** Consecutive blocked reports from the same flow; absent in older records (reads as zero). */
  blockedReportStreak?: number
  /** Stable identity of the flow for the last arm/wake; absent in older records. */
  flow?: string
  /** One-cycle runtime fallback, stored by stable flow identities rather than functions. */
  flowFallback?: { readonly fromKey: string; readonly to: string }
  /** Belt length resolved for the last arm/wake, used by the exhausted-report rule. */
  beltLength?: number
  /** Bounded recent event turn keys handled for this arm. */
  recentReportKeys?: string[]
  /** Legacy single-key mirror; new records also carry recentReportKeys. */
  lastReportKey?: string
  /** Durable stop marker; hydration must not restore this record as an arm. */
  stopped?: boolean
}

function hasValidRecordIdentity(key: string, record: Partial<WorkWatchRecord>): boolean {
  if (record.armId !== undefined && !isArmId(record.armId)) return false
  if (record.armOrder !== undefined && (typeof record.armOrder !== "number" || !Number.isSafeInteger(record.armOrder) || record.armOrder < 0)) return false
  if (!key.startsWith(RECORD_PREFIX)) return false
  const suffix = key.slice(RECORD_PREFIX.length)
  const separator = suffix.indexOf("/")
  const keySessionID = separator === -1 ? suffix : suffix.slice(0, separator)
  const keyArmId = separator === -1 ? undefined : suffix.slice(separator + 1)
  if (keySessionID !== record.sessionID) return false
  return keyArmId === undefined || (keyArmId === record.armId && isArmId(keyArmId))
}

/** Parse one stored record: the key must sit under the record prefix, and its suffix, not the body, is authoritative for the session id. */
export function parseRecord(key: string, value: unknown): WorkWatchRecord | undefined {
  if (!isRecord(value)) return undefined
  const r = value as Partial<WorkWatchRecord>
  if (r.version !== 1 || !isSessionId(r.sessionID) || typeof r.reportSeen !== "boolean" || typeof r.armedAtMs !== "number" || !Number.isFinite(r.armedAtMs) || r.armedAtMs < 0) return undefined
  if (!hasValidRecordIdentity(key, r)) return undefined
  if (r.idleSinceMs !== undefined && (typeof r.idleSinceMs !== "number" || !Number.isFinite(r.idleSinceMs) || r.idleSinceMs < 0)) return undefined
  const badStreak = r.exhaustedStreak !== undefined && (typeof r.exhaustedStreak !== "number" || !Number.isInteger(r.exhaustedStreak) || r.exhaustedStreak < 0)
  const badBlockedStreak = r.blockedReportStreak !== undefined && (typeof r.blockedReportStreak !== "number" || !Number.isInteger(r.blockedReportStreak) || r.blockedReportStreak < 0)
  const badFlow = r.flow !== undefined && (typeof r.flow !== "string" || r.flow.length === 0)
  const fallback = (value as { flowFallback?: unknown }).flowFallback
  const badFallback = fallback !== undefined && (!isRecord(fallback) || typeof fallback.fromKey !== "string" || fallback.fromKey.length === 0 || typeof fallback.to !== "string" || fallback.to.length === 0)
  const badLastReportKey = r.lastReportKey !== undefined && typeof r.lastReportKey !== "string"
  const badStopped = r.stopped !== undefined && typeof r.stopped !== "boolean"
  const recent = (value as { recentReportKeys?: unknown }).recentReportKeys
  const badRecent = recent !== undefined && (!isArray(recent) || recent.length > WORK_REPORT_KEY_HISTORY_LIMIT || Array.from(recent).some((key) => typeof key !== "string"))
  const badBeltLength = r.beltLength !== undefined && (typeof r.beltLength !== "number" || !Number.isInteger(r.beltLength) || r.beltLength < 0)
  if (r.stepIndex !== undefined && (typeof r.stepIndex !== "number" || !Number.isInteger(r.stepIndex) || r.stepIndex < 0) || badStreak || badBlockedStreak || badFlow || badFallback || badLastReportKey || badStopped || badRecent || badBeltLength) return undefined
  let recentReportKeys: string[] | undefined
  if (recent !== undefined || r.lastReportKey !== undefined) {
    recentReportKeys = mergeReportKeyHistories(recent === undefined ? [] : recent as string[])
    if (r.lastReportKey !== undefined) recentReportKeys = rememberReportKey(recentReportKeys, r.lastReportKey)
  }
  return {
    version: 1,
    sessionID: r.sessionID,
    ...(r.armId === undefined ? {} : { armId: r.armId }),
    ...(r.armOrder === undefined ? {} : { armOrder: r.armOrder }),
    reportSeen: r.reportSeen,
    idleSinceMs: r.idleSinceMs,
    armedAtMs: r.armedAtMs,
    stepIndex: r.stepIndex,
    exhaustedStreak: r.exhaustedStreak,
    blockedReportStreak: r.blockedReportStreak,
    beltLength: r.beltLength,
    flow: r.flow,
    flowFallback: r.flowFallback ? { fromKey: r.flowFallback.fromKey, to: r.flowFallback.to } : undefined,
    recentReportKeys,
    lastReportKey: r.lastReportKey ?? recentReportKeys?.at(-1),
    ...(r.stopped === undefined ? {} : { stopped: r.stopped }),
    // Invalid health reads as healthy: the arm outranks this cache, and two strikes plus a
    // park re-learn the failure instead of a corrupt blob silently ending the loop.
    modelHealth: readHealth((value as { modelHealth?: unknown }).modelHealth),
  }
}

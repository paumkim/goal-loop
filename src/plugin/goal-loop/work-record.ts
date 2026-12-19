/**
 * Durable work-arm record: the persisted shape under `work/v1/<sessionID>` and its parser.
 *
 * Split out of `work-watcher.ts` so the watcher stays under the source-size ratchet; the
 * record format is a storage contract of its own (older records must keep parsing).
 */
import { isRecord } from "../../core/foundation/record.ts"
import { readHealth, type WorkModelHealth } from "./work-model.ts"

export const RECORD_PREFIX = "work/v1/"

export const keyFor = (sessionID: string): string => `${RECORD_PREFIX}${sessionID}`

export interface WorkWatchRecord {
  version: 1
  sessionID: string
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
}

/** Parse one stored record: the key must sit under the record prefix, and its suffix, not the body, is authoritative for the session id. */
export function parseRecord(key: string, value: unknown): WorkWatchRecord | undefined {
  if (!isRecord(value)) return undefined
  const r = value as Partial<WorkWatchRecord>
  if (r.version !== 1 || typeof r.sessionID !== "string" || typeof r.reportSeen !== "boolean" || typeof r.armedAtMs !== "number" || !Number.isFinite(r.armedAtMs)) return undefined
  if (!key.startsWith(RECORD_PREFIX) || key.slice(RECORD_PREFIX.length) !== r.sessionID) return undefined
  if (r.idleSinceMs !== undefined && (typeof r.idleSinceMs !== "number" || !Number.isFinite(r.idleSinceMs))) return undefined
  const badStreak = r.exhaustedStreak !== undefined && (typeof r.exhaustedStreak !== "number" || !Number.isFinite(r.exhaustedStreak) || r.exhaustedStreak < 0)
  const badBlockedStreak = r.blockedReportStreak !== undefined && (typeof r.blockedReportStreak !== "number" || !Number.isFinite(r.blockedReportStreak) || r.blockedReportStreak < 0)
  if (r.stepIndex !== undefined && (typeof r.stepIndex !== "number" || !Number.isFinite(r.stepIndex) || r.stepIndex < 0) || badStreak || badBlockedStreak) return undefined
  return {
    version: 1,
    sessionID: r.sessionID,
    reportSeen: r.reportSeen,
    idleSinceMs: r.idleSinceMs,
    armedAtMs: r.armedAtMs,
    stepIndex: r.stepIndex,
    exhaustedStreak: r.exhaustedStreak,
    blockedReportStreak: r.blockedReportStreak,
    // Invalid health reads as healthy: the arm outranks this cache, and two strikes plus a
    // park re-learn the failure instead of a corrupt blob silently ending the loop.
    modelHealth: readHealth((value as { modelHealth?: unknown }).modelHealth),
  }
}

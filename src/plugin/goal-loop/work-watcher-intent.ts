import { isSessionId } from "../../core/coordinator/coordinator-wait.ts"
import { isRecord } from "../../core/foundation/record.ts"
import { isArmId } from "./work-record.ts"

/** Immutable stop intents live outside the arm-record namespace so stale arm writes cannot erase them. */
export const WORK_STOP_PREFIX = "work/arm-stop/v1/"
export const WORK_STOP_HINT_PREFIX = "work/arm-stop-hint/v1/"

export interface WorkArmIdentity {
  readonly armId?: string
  readonly order: number
}

export interface WorkStopIntent {
  readonly version: 1
  readonly sessionID: string
  readonly order: number
  readonly operationId: string
  readonly armId?: string
}

let lastWorkOrder = 0
let fallbackSequence = 0

/** A process-local logical clock keeps same-millisecond arm/stop calls ordered across watcher instances. */
export function allocateWorkOrder(now: number): number {
  const candidate = Number.isFinite(now) && now >= 0 ? Math.floor(now) : Date.now()
  lastWorkOrder = Math.max(lastWorkOrder + 1, candidate)
  return lastWorkOrder
}

function newOperationId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  fallbackSequence += 1
  return `work-${Date.now().toString(36)}-${fallbackSequence.toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function createArmIdentity(now: number): { readonly armId: string; readonly armOrder: number } {
  return { armId: newOperationId(), armOrder: allocateWorkOrder(now) }
}

export function createStopIntent(sessionID: string, armId: string | undefined, now: number): WorkStopIntent {
  return {
    version: 1,
    sessionID,
    order: allocateWorkOrder(now),
    operationId: newOperationId(),
    ...(armId === undefined ? {} : { armId }),
  }
}

export function stopKeyFor(sessionID: string, operationId: string): string {
  return `${WORK_STOP_PREFIX}${sessionID}/${operationId}`
}

export function stopHintKeyFor(sessionID: string): string {
  return `${WORK_STOP_HINT_PREFIX}${sessionID}`
}

export function parseStopIntent(key: string, value: unknown, hint = false): WorkStopIntent | undefined {
  if (!isRecord(value)) return undefined
  const prefix = hint ? WORK_STOP_HINT_PREFIX : WORK_STOP_PREFIX
  if (!key.startsWith(prefix)) return undefined
  const record = value as Partial<WorkStopIntent>
  if (record.version !== 1 || !isSessionId(record.sessionID) || typeof record.order !== "number" || !Number.isSafeInteger(record.order) || record.order < 0) return undefined
  if (!isArmId(record.operationId)) return undefined
  if (record.armId !== undefined && !isArmId(record.armId)) return undefined
  if (hint) {
    if (key !== stopHintKeyFor(record.sessionID)) return undefined
  } else {
    const suffix = key.slice(prefix.length)
    const separator = suffix.indexOf("/")
    if (separator === -1 || suffix.slice(0, separator) !== record.sessionID || suffix.slice(separator + 1) !== record.operationId) return undefined
  }
  return {
    version: 1,
    sessionID: record.sessionID,
    order: record.order,
    operationId: record.operationId,
    ...(record.armId === undefined ? {} : { armId: record.armId }),
  }
}

/** A stop for the same arm wins even if a clock skewed; otherwise only a newer stop wins. */
export function stopAppliesToArm(stop: WorkStopIntent, arm: WorkArmIdentity): boolean {
  return stop.order >= arm.order || (stop.armId !== undefined && stop.armId === arm.armId)
}

export function compareWorkArmIdentity(left: WorkArmIdentity, right: WorkArmIdentity): number {
  if (left.order !== right.order) return left.order < right.order ? -1 : 1
  const leftId = left.armId ?? ""
  const rightId = right.armId ?? ""
  if (leftId === rightId) return 0
  return leftId < rightId ? -1 : 1
}

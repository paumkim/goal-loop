import type { BeltStep } from "./work-belt.ts"
import type { WorkFlow } from "./work-flow.ts"
import { handleWorkReport, type WorkModelNotice } from "./work-report.ts"
import { hasRecentReportKey, mergeReportKeyHistories, rememberReportKey } from "./work-report-keys.ts"
import type { PendingWorkReport, WatcherLog, WorkWatchState } from "./work-watcher-types.ts"

const PENDING_REPORT_LIMIT = 32

export interface WorkReportBufferDeps {
  readonly sessions: Map<string, WorkWatchState>
  readonly pendingReports: Map<string, PendingWorkReport[]>
  readonly flushingReports: Set<string>
  readonly flowPending: Set<string>
  readonly flowUnresolved: Set<string>
  readonly flow: WorkFlow
  readonly belt: readonly BeltStep[] | undefined
  readonly now: () => number
  readonly idleMs: number
  readonly notify: (sessionID: string, notice: WorkModelNotice) => void
  readonly log: WatcherLog
  readonly saveState: (sessionID: string, state: WorkWatchState) => Promise<void>
  readonly removeState: (sessionID: string, state: WorkWatchState) => void
}

export interface WorkReportBuffer {
  readonly buffer: (sessionID: string, text: string | undefined, turnKey: string | undefined) => void
  readonly process: (sessionID: string, state: WorkWatchState, text: string | undefined, turnKey: string | undefined) => boolean
  readonly flush: (sessionID: string) => void
}

/** Owns bounded report buffering and ordered, interruption-safe flushing. */
export function createWorkReportBuffer(deps: WorkReportBufferDeps): WorkReportBuffer {
  const { sessions, pendingReports, flushingReports, flowPending, flowUnresolved, flow, belt, now, idleMs, notify, log, saveState, removeState } = deps
  const buffer = (sessionID: string, text: string | undefined, turnKey: string | undefined): void => {
    const queued = pendingReports.get(sessionID) ?? []
    if (turnKey !== undefined && queued.some((report) => report.turnKey === turnKey)) return
    pendingReports.set(sessionID, [...queued, { text, turnKey }].slice(-PENDING_REPORT_LIMIT))
  }
  const process = (sessionID: string, state: WorkWatchState, text: string | undefined, turnKey: string | undefined): boolean => {
    const recentReportKeys = mergeReportKeyHistories(state.recentReportKeys, state.lastReportKey === undefined ? undefined : [state.lastReportKey])
    if (turnKey !== undefined && hasRecentReportKey(recentReportKeys, turnKey)) return true
    const wiringError = handleWorkReport(sessionID, state, text, {
      flow,
      belt,
      now,
      idleMs,
      notify: (notice) => notify(sessionID, notice),
      log,
      onWiringError: () => {
        sessions.delete(sessionID)
        removeState(sessionID, state)
      },
    })
    if (wiringError) return true
    if (sessions.get(sessionID) !== state) return false
    if (turnKey !== undefined) {
      state.recentReportKeys = rememberReportKey(recentReportKeys, turnKey)
      state.lastReportKey = turnKey
    }
    void saveState(sessionID, state)
    return true
  }
  const flush = (sessionID: string): void => {
    if (flushingReports.has(sessionID)) return
    const state = sessions.get(sessionID)
    if (!state || flowPending.has(sessionID) || flowUnresolved.has(sessionID)) return
    flushingReports.add(sessionID)
    const normalize = (reports: PendingWorkReport[]): PendingWorkReport[] => {
      const seen = new Set<string>()
      return reports.filter((report) => {
        if (report.turnKey === undefined) return true
        if (seen.has(report.turnKey)) return false
        seen.add(report.turnKey)
        return true
      }).slice(0, PENDING_REPORT_LIMIT)
    }
    try {
      while (true) {
        const queued = pendingReports.get(sessionID)
        if (!queued?.length) {
          pendingReports.delete(sessionID)
          return
        }
        if (sessions.get(sessionID) !== state || flowPending.has(sessionID) || flowUnresolved.has(sessionID)) return
        const report = queued[0]!
        let processed = false
        try {
          processed = process(sessionID, state, report.text, report.turnKey)
        } finally {
          if (!processed) {
            const latest = pendingReports.get(sessionID) ?? []
            if (latest[0] !== report && sessions.has(sessionID)) pendingReports.set(sessionID, normalize([...queued, ...latest]))
          }
        }
        if (!processed || !sessions.has(sessionID)) return
        const latest = pendingReports.get(sessionID) ?? []
        const remaining = latest[0] === report ? latest.slice(1) : normalize([...queued.slice(1), ...latest])
        if (remaining.length) pendingReports.set(sessionID, remaining)
        else pendingReports.delete(sessionID)
      }
    } finally {
      flushingReports.delete(sessionID)
    }
  }
  return { buffer, process, flush }
}

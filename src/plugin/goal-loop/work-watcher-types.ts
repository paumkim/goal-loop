import type { WorkReportState } from "./work-report.ts"

export interface WorkWatchState extends WorkReportState {
  /** When the session was armed; persisted so the HUD uptime survives reloads. */
  armedAtMs: number
  /** Unique arm generation used to fence writes from other watcher instances. */
  armId?: string
  /** Logical arm order used to compare arm/stop intent across instances. */
  armOrder?: number
  /** Wake count driving the empty-belt rotation. */
  stepIndex: number
}

export interface PendingWorkReport {
  readonly text?: string
  readonly turnKey?: string
}

export interface FlowResolution {
  readonly generation: number
  readonly promise: Promise<void>
}

export interface WatcherLog {
  warn: (message: string, fields?: Record<string, unknown>) => void
}

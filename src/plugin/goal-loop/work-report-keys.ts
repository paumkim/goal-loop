/** Bounded terminal-report key history shared by the event pump and watcher. */
export const WORK_REPORT_KEY_HISTORY_LIMIT = 8

export function hasRecentReportKey(history: readonly string[] | undefined, key: string): boolean {
  return history?.includes(key) ?? false
}

/** Append a key as newest while retaining a bounded, oldest-to-newest history. */
export function rememberReportKey(history: readonly string[] | undefined, key: string): string[] {
  const next = (history ?? []).filter((candidate) => candidate !== key)
  next.push(key)
  return next.slice(-WORK_REPORT_KEY_HISTORY_LIMIT)
}

/** Merge histories without allowing a stale hydration to grow the durable bound. */
export function mergeReportKeyHistories(...histories: Array<readonly string[] | undefined>): string[] {
  let merged: string[] = []
  for (const history of histories) {
    for (const key of history ?? []) merged = rememberReportKey(merged, key)
  }
  return merged
}

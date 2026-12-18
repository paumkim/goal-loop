/** Pure text helpers for the work-loop stripe: the idle countdown and the work uptime clock. No I/O, no JSX. */
import type { WorkLoopSnapshot } from "../foundation/types.ts"

/** Complete-idle time the work watcher requires before it wakes an armed session (mirrors `WORK_IDLE_MS`). */
export const WORK_IDLE_TARGET_MS = 60_000

const idleClock = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`
}

/** Fixed unit sizes for the work uptime clock, largest first (a year is 365d, a month 30d — a duration, not a calendar date). */
const WORK_ELAPSED_UNITS: readonly (readonly [suffix: string, seconds: number])[] = [
  ["y", 31_536_000],
  ["mo", 2_592_000],
  ["wk", 604_800],
  ["d", 86_400],
  ["h", 3_600],
  ["m", 60],
  ["s", 1],
]

/**
 * The work uptime at a glance: the three largest nonzero units of the span since `work` armed the
 * loop (`45s`, `2m 09s`, `1h 02m 09s`, `2d 04h 12m`, `3wk 2d 04h`, `1y 02mo 05d`). Seconds stay in
 * the parts below a day, so the display visibly ticks every second for as long as anyone watches;
 * at day scale and beyond the minute (or hour) is the honest grain. Trailing units are zero-padded
 * to two cells; a non-finite or past span reads `0s` — clock skew never paints a negative uptime.
 */
export const workElapsedText = (ms: number): string => {
  const totalSeconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0
  if (totalSeconds === 0) return "0s"
  const parts: [value: number, suffix: string][] = []
  let rest = totalSeconds
  for (const [suffix, size] of WORK_ELAPSED_UNITS) {
    const value = Math.floor(rest / size)
    if (value > 0) {
      parts.push([value, suffix])
      rest -= value * size
    }
  }
  return parts
    .slice(0, 3)
    .map(([value, suffix], index) => `${index === 0 ? value : String(value).padStart(2, "0")}${suffix}`)
    .join(" ")
}

/**
 * The jump-row text for an armed work loop, in exactly two states: the live idle countdown while
 * the session is being observed completely idle (`work idle 0:37 / 1:00 · work`, or `· retry`
 * when no summary report was captured), and the plain active state (`work`) the moment the idle
 * clock is not running — executing, blocked, or between the wake claim and its turn. The snapshot
 * still carries the probe's `blocker` for diagnostics, but it never rides the row: active reads
 * just `work`. When the arm time is known, every state appends the work uptime (` · up 2d 04h 12m`):
 * the span since the `work` trigger, counting idle and active alike, so one session's age is
 * readable at any scale from seconds to years. `includeUptime=false` drops just that suffix.
 * Empty when nothing is armed. Pure: callers pass the current time so tests pin the text.
 */
export const workIdleText = (work: WorkLoopSnapshot | null | undefined, nowMs: number, includeUptime: boolean = true): string => {
  if (!work?.armed) return ""
  const uptime =
    includeUptime && work.armedAtMs !== undefined && Number.isFinite(work.armedAtMs)
      ? ` · up ${workElapsedText(nowMs - work.armedAtMs)}`
      : ""
  // A parked wake cannot fire before `blockedUntilMs`: its countdown would promise a wake the
  // watcher will not send, so the row reads plain `work` until the block lifts.
  if (work.idleSinceMs === undefined || (work.blockedUntilMs ?? 0) > nowMs) return `work${uptime}`
  const elapsed = idleClock(nowMs - work.idleSinceMs)
  return `work idle ${elapsed} / ${idleClock(WORK_IDLE_TARGET_MS)} · ${work.reportSeen ? "work" : "retry"}${uptime}`
}

/**
 * Motion guard: no animation when the user asked for none (NO_COLOR) or the terminal cannot
 * animate (TERM=dumb). The host conversation renders in the same terminal, so the common
 * conventions apply without a plugin-specific variable.
 */
export const motionDisabled = (env: Record<string, string | undefined>): boolean =>
  env.NO_COLOR !== undefined || env.TERM === "dumb"

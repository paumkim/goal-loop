/**
 * Narrow interfaces the plugin depends on. The plugin entry adapts OpenCode's context to them;
 * tests substitute fakes. Nothing in here imports OpenCode, so the core stays host-agnostic.
 */
import type { Notice, UsageSnapshot } from "../core/foundation/types.ts"

export type Delivery = "steer" | "queue"

export interface PromptAttachments {
  readonly files?: ReadonlyArray<unknown>
  readonly agents?: ReadonlyArray<unknown>
  readonly skills?: ReadonlyArray<unknown>
}

export interface SessionPort {
  prompt(input: { sessionID: string; text: string; delivery: Delivery } & PromptAttachments): Promise<void>
  synthetic(input: {
    sessionID: string
    text: string
    description?: string
    metadata?: Record<string, string | number | boolean>
    delivery?: Delivery
    resume?: boolean
  }): Promise<void>
  /** Cumulative session spend, or undefined when unavailable. */
  usage(sessionID: string): Promise<UsageSnapshot | undefined>
  /**
   * Ask the host to compact the session's context. `cold` installs an empty replay window so the next turn sees no
   * conversation at all; ordinary auto-compaction leaves it unset.
   */
  compact(sessionID: string, opts?: { cold?: boolean }): Promise<void>
}

export interface BackgroundWork {
  readonly subagents: number
  readonly shells: number
}

export interface BackgroundPort {
  /**
   * Background work for a session. REJECTS when the check itself cannot be answered (e.g. a
   * parent lookup failed): unknown work is not zero work. Callers fail closed on rejection
   * (defer/retry the verdict, treat the session as not idle) — never guess 0.
   */
  busy(sessionID: string): Promise<BackgroundWork>
}

export interface StoragePort {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  scan(options: { prefix: string; after?: string; limit?: number }): Promise<{
    readonly entries: ReadonlyArray<{ readonly key: string; readonly value: unknown }>
    readonly next?: string
  }>
}

/**
 * The next cursor for a paginated `StoragePort.scan`, or `undefined` on the last page.
 * A cursor that repeats the one just used — or any cursor already handed out by this
 * scan (a cycle) — is a malfunctioning scan, not exhaustion: following it would loop
 * forever re-reading the same pages. Throwing lets each caller's existing failure path
 * own the outcome (warn-and-keep, torn-scan discard, report failure) instead of the
 * scan itself folding a hang into a definitive empty/complete answer.
 */
export function advanceScanCursor(after: string | undefined, next: string | undefined, seen: Set<string>): string | undefined {
  if (!next) return undefined;
  if (next === after || seen.has(next)) {
    throw new Error(`storage scan cursor did not advance: ${JSON.stringify(next)}`);
  }
  seen.add(next);
  return next;
}

export interface EmitterPort {
  notice(notice: Notice): void
}

export interface Clock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface Logger {
  info(message: string, extra?: Record<string, unknown>): void
  warn(message: string, extra?: Record<string, unknown>): void
  error(message: string, extra?: Record<string, unknown>): void
  /** Optional low-verbosity level for best-effort reads that fall back on failure. */
  debug?(message: string, extra?: Record<string, unknown>): void
}


export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, Math.min(ms, 2_147_483_647)) // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
    // Never keep the host process alive just for a goal timer.
    ;(handle as { unref?: () => void }).unref?.()
    return handle
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

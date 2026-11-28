// Idle check-in backoff tops out at 4× the base interval so a stalled goal still gets periodic reminders.
export const MAX_CHECKIN_BACKOFF_FACTOR = 4

/**
 * One clamp for verify concurrency, shared by the executor and every reported matrix so the reported
 * value can never bypass the 1–8 bound the runner actually enforces.
 */
export const clampedVerifyConcurrency = (value: number): number => Math.max(1, Math.min(8, Math.floor(value || 2)))

export const RETRY_BASE_MS = 15_000
export const RETRY_MAX_MS = 5 * 60_000
export const REEVALUATE_BASE_MS = 10_000
/**
 * Exponential backoff with a cap. Two growth curves, intentionally different: evaluator retries use
 * `REEVALUATE_BASE_MS × 3ⁿ` (10s → 30s → 90s; evaluator failures are usually transient and cheap to retry),
 * planner/continue retries use `RETRY_BASE_MS × 4ⁿ` (15s → 60s → 240s; a failing planner or dispatch
 * burns a full model round-trip, so back off harder). Both are capped at RETRY_MAX_MS.
 */
export const backoffMs = (base: number, growth: number, exponent: number) => Math.min(base * growth ** exponent, RETRY_MAX_MS)
/** Fixed backoff for rate/usage-limit-class failures; these windows clear on their own. */
export const PAUSE_RETRY_MS = 15 * 60_000
/** Backoff for a failed synthetic-continue dispatch. */
export const CONTINUE_RETRY_MS = 60_000

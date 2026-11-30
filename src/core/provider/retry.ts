/**
 * How long to wait before retrying.
 *
 * The provider's own backoff note wins when it sent one (`Retry-After`, `x-ratelimit-reset*`). The
 * plugin's schedule (`src/runtime/controller/loop.ts`) is only the fallback: it is a guess, the header
 * is the provider telling us. This file deliberately knows nothing about goals or controllers.
 */
import type { ProviderSignal } from "./signal.ts"

/**
 * `signal.retryAfterMs` when it is a finite non-negative number, otherwise `fallbackMs`.
 * Never returns a negative or fractional delay.
 */
export function retryDelayMs(signal: ProviderSignal, fallbackMs: number): number {
  const wait = signal.retryAfterMs
  if (typeof wait === "number" && Number.isFinite(wait) && wait >= 0) return Math.floor(wait)
  return Math.max(0, Math.floor(fallbackMs))
}
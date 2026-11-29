/**
 * Estimates the model-visible context size of a session from loosely typed messages.
 * Pure and dependency-free so it stays unit-testable. Works on the raw context payload
 * (messages after the last compaction) and tolerates schema drift across OpenCode releases.
 *
 * The estimate is read from the post-compaction window only: when the payload carries a
 * completed compaction message, assistant steps at or before it are ignored — they belong to
 * a context that no longer exists. Before any post-compaction assistant step has landed there
 * is no count to read, and `undefined` is the honest answer — never the stale pre-compaction total.
 */

type Unknown = Record<string, unknown>

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

/** Token numbers carried by an assistant message; any subset may be present. */
interface TokenUsage {
  input?: number
  cacheRead?: number
  cacheWrite?: number
}

/** Reads `tokens` off an assistant-ish message. Returns undefined when there is nothing usable. */
function readTokens(message: Unknown): TokenUsage | undefined {
  const tokens = message.tokens
  if (typeof tokens !== "object" || tokens === null) return undefined
  const t = tokens as Unknown
  const cache = (typeof t.cache === "object" && t.cache !== null ? t.cache : {}) as Unknown
  const input = num(t.input)
  const cacheRead = num(cache.read)
  const cacheWrite = num(cache.write)
  if (input === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined
  return { input, cacheRead, cacheWrite }
}

/** Index of the last completed compaction message in the payload, or -1 when none is present. */
function lastCompactionIndex(messages: readonly unknown[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (typeof message !== "object" || message === null) continue
    const m = message as Unknown
    if (m.type === "compaction" && m.status === "completed") return i
  }
  return -1
}

/**
 * Estimates the prompt tokens the model would see next from the last assistant message's usage:
 * `input + cache.read + cache.write`. Reasoning and output are not part of the prompt context;
 * the output already became (part of) the input of the next step. Only assistant messages after the
 * last completed compaction count — a pre-compaction step describes a context that was replaced.
 * Assistant messages without usable token numbers are skipped, not fatal. Returns undefined when no
 * such assistant message is present (the honest state in the window between a landing and the next
 * step completing — never fabricated).
 */
export function estimateContextTokens(messages: readonly unknown[]): number | undefined {
  const boundary = lastCompactionIndex(messages)
  for (let i = messages.length - 1; i > boundary; i--) {
    const message = messages[i]
    if (typeof message !== "object" || message === null) continue
    const m = message as Unknown
    if (m.type !== "assistant") continue
    const usage = readTokens(m)
    if (!usage) continue
    return (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
  }
  return undefined
}

/** Rough characters per token for the fallback. Conservative: over-estimating compacts early (safe), under-estimating is bounded by the fallback floor. */
const FALLBACK_CHARS_PER_TOKEN = 4

/** Cap on post-compaction messages the fallback inspects, so an oversized payload cannot make the estimate unbounded. */
const FALLBACK_SCAN_MESSAGES = 200

/** Usage-less assistant rows required before the fallback is trusted; one row is the honest post-landing window. */
const FALLBACK_MIN_UNKNOWN_ROWS = 2

/** Approximate token count from the serialized post-compaction window, used only when no usage row exists. */
function estimateContextBytes(messages: readonly unknown[]): number | undefined {
  const boundary = lastCompactionIndex(messages)
  if (boundary + 1 >= messages.length) return undefined
  const window = messages.slice(Math.max(boundary + 1, messages.length - FALLBACK_SCAN_MESSAGES))
  let chars = 0
  for (const message of window) {
    if (typeof message === "string") {
      chars += message.length
      continue
    }
    if (typeof message !== "object" || message === null) continue
    try {
      chars += JSON.stringify(message).length
    } catch {
      // A cyclic/exotic payload cannot be measured; skip it instead of failing the estimate.
    }
  }
  return Math.round(chars / FALLBACK_CHARS_PER_TOKEN)
}

/**
 * Estimate for the threshold compactor: prefer the newest assistant row with real token usage; when the
 * post-compaction window has none, fall back to a bounded byte estimate after `FALLBACK_MIN_UNKNOWN_ROWS`
 * usage-less assistant rows. Returns undefined only when there is no post-compaction content to measure
 * at all (the honest window right after a landing), so a missing usage field cannot bypass compaction.
 */
export function estimateContextTokensWithFallback(messages: readonly unknown[]): number | undefined {
  const exact = estimateContextTokens(messages)
  if (exact !== undefined) return exact
  const boundary = lastCompactionIndex(messages)
  let unknown = 0
  for (let i = messages.length - 1; i > boundary; i--) {
    const message = messages[i]
    if (typeof message === "object" && message !== null && (message as Unknown).type === "assistant") unknown++
  }
  if (unknown < FALLBACK_MIN_UNKNOWN_ROWS) return undefined
  return estimateContextBytes(messages)
}

/**
 * Shape of `Model.Info.limit` in OpenCode v2 (@opencode/schema/model.ts). `context` is the full window,
 * `input` (when reported) is the largest prompt the model accepts, `output` is reserved for the reply.
 */
export interface ModelLimit {
  readonly context: number
  readonly input?: number
  readonly output?: number
}

/**
 * The largest prompt the model takes, mirroring OpenCode v2's `inputWindow(limit)` in
 * `packages/core/src/session/compaction.ts`: when both `input` and `context` are reported the context
 * window also holds the reply, so a catalog's `input > context` override cannot be used in full — the
 * usable window is their minimum. An unknown `input` falls back to `context`; zero/unknown stays 0.
 * This is the window OpenCode itself reads against for compaction, so the HUD meter must use the same
 * number rather than the plugin's own compact threshold.
 */
export function inputWindow(limit: ModelLimit | undefined | null): number {
  if (!limit) return 0
  const context = num(limit.context) ?? 0
  const input = num(limit.input) ?? 0
  return input && context ? Math.min(input, context) : input || context
}

import { COMPACT_COOLDOWN_MS, COMPACT_MISS_RETRY } from "../../core/constants.ts"

/**
 * Minimum gap between two re-anchors armed for the same session. A compaction can land for several
 * reasons at once (host auto-compact, a boundary request, a restart restore); each used to push its own
 * re-anchor line and the "goal-loop · re-anchor after compaction" entries stacked up in the transcript.
 * One re-anchor carries the same ground truth for all of them.
 */
// Re-anchor coalescing shares the compaction cooldown window (same "don't hammer the host" budget).
export const REANCHOR_MIN_INTERVAL_MS = COMPACT_COOLDOWN_MS
// Token→character budget factor for the loop-summary cap: one prompt token is ~4 characters of text.
export const SUMMARY_CHARS_PER_TOKEN = 4

// COMPACT_MISS_RETRY lives in core/constants.ts (single source with the HUD); re-exported here for existing consumers.

/**
 * The one host-unwilling warning, shared with its acceptance pins so code and tests cannot drift. States the
 * trickle contract in plain words: the loop keeps running, and re-requests slow down after the forced retry.
 */
export const COMPACT_MISS_NOTICE =
  `The boundary compaction has not landed after ${COMPACT_MISS_RETRY} armed iterations; re-requests drop to a trickle every 3rd arm. The loop keeps running. Run /compact manually if you want it now.`

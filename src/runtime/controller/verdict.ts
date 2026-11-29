import { normalizeConditionText as normalizeCondition } from "../../core/format.ts"
import type { GoalRecord, LoopEntry } from "../../core/types.ts"
import * as Prompt from "../../core/prompts.ts"
import { inspectImprovementBacklog, normalizeDedupeKey, selectNextBacklogItem } from "../../core/improvement-backlog.ts"
import { dedupeCandidates, triageTrackedFiles } from "../../core/todo-candidates.ts"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { tokensOf } from "./state.ts"

// Conditions that name production of a thing: tests/files/merges/commits/artifacts. Used by the zero-tool
// met-rejection in evaluate(); "all tests pass" included — met with zero tool use is never accepted for these.
export const PRODUCING_CONDITION = /\b(tests?|files?|merge|merged|commit|create|created|implement|write|fix|build|refactor)\b/i

/** Near-duplicate gates; named once so the code and the comments describing it cannot drift. */
export const NEAR_DUP_CONTAINMENT = 0.7
export const NEAR_DUP_JACCARD = 0.6
/** Instruction scaffolding common to nearly every coded goal. Overlap on these alone is not a duplicate. */
export const GOAL_SCAFFOLDING = new Set("a an and are both cat containing create do files for from in is it of only or print text that the them then this to verify with".split(" "))
export const distinctive = (tokens: ReadonlySet<string>): Set<string> => {
  const kept = new Set([...tokens].filter((token) => !GOAL_SCAFFOLDING.has(token)))
  return kept.size > 0 ? kept : new Set(tokens)
}
/**
 * Near-duplicate test between two normalized token sets: containment (|A ∩ B| / min(|A|, |B|)) >= NEAR_DUP_CONTAINMENT
 * or Jaccard >= NEAR_DUP_JACCARD, AND the same test on tokens with generic instruction scaffolding removed. Without the
 * second test, two different tasks written in the same template ("create notes/X ... print with cat to verify")
 * share enough boilerplate to look like the same goal. Empty token sets never match. Shared by the loop planner
 * gate (scan bounded by MAX_VERDICT_HISTORY_ENTRIES <= 20 / MAX_LOOP_HISTORY_ENTRIES) and the arming-side
 * no-new-gap gate (XLV), where the scanned ledger is bounded by MAX_COMPLETED_CONDITION_ENTRIES (100).
 */
export const isNearDuplicate = (a: Set<string>, b: Set<string>): boolean => {
  if (a.size === 0 || b.size === 0) return false
  const overlap = (left: ReadonlySet<string>, right: ReadonlySet<string>) => {
    let intersection = 0
    for (const token of left) if (right.has(token)) intersection += 1
    const containment = intersection / Math.min(left.size, right.size)
    const union = left.size + right.size - intersection
    return containment >= NEAR_DUP_CONTAINMENT || (union > 0 && intersection / union >= NEAR_DUP_JACCARD)
  }
  if (!overlap(a, b)) return false
  const da = distinctive(a)
  const db = distinctive(b)
  return da.size > 0 && db.size > 0 && overlap(da, db)
}

/**
 * The completed-condition ledger of one record, as raw condition strings (deduped by exact match): the persisted
 * `completedConditions` (harness-measured completed iterations), the retained iteration conditions that verdicts met,
 * and — only when the record reached `achieved` — its own condition. A cleared or failed arm never completed its
 * condition, so re-arming the same objective must not be refused on that account. The loop objective is NOT
 * included: it is the constant target of a run, not demonstrated work, and its iteration-1 condition already
 * covers the re-arm question. Matching normalizes at comparison time — same posture as the loop advance gate,
 * which scans the persisted ledger verbatim rather than at write time.
 */
export const ledgerOf = (record: GoalRecord): Set<string> => {
  const set = new Set<string>()
  const add = (value: string | undefined) => {
    if (value && normalizeCondition(value)) set.add(value)
  }
  for (const entry of record.completedConditions ?? []) add(entry)
  if (record.status === "achieved") add(record.condition)
  for (const entry of record.loopHistory ?? []) add(entry.condition)
  return set
}
/**
 * Load the repo's improvement backlog and select the highest-priority unblocked open item
 * for loop planning, de-duplicated against completed conditions/history. Returns undefined
 * when the ledger is missing, unreadable, invalid, or yields no selectable item (fallback).
 * Async on purpose: the read runs off the event loop because this is called on the loop-advance
 * path, which also emits and commits and must not stall on a growing ledger file.
 */
/** Reader seam: the default uses the thread pool so the loop-advance tick never blocks on the backlog read. */
export type BacklogReader = (path: string) => Promise<string>

export const selectBacklogSuggestion = async (
  directory: string,
  record: GoalRecord,
  history: ReadonlyArray<LoopEntry>,
  read: BacklogReader = (path) => readFile(path, "utf8"),
): Promise<Prompt.BacklogSuggestion | undefined> => {
  let text: string
  try {
    text = await read(join(directory, "docs", "improvement-backlog.json"))
  } catch {
    return undefined
  }

  let inspected
  try {
    inspected = inspectImprovementBacklog(text)
  } catch {
    return undefined
  }
  // parse already rejects invalid backlog text; any successfully parsed backlog is validated.
  if (inspected.backlog.items.length === 0) return undefined

  // Build completed text corpus for de-dup: ledger, history conditions/summaries/reasons, and current condition/objective.
  const completedTexts: string[] = []
  const pushText = (value: string | undefined) => {
    if (value && value.trim()) completedTexts.push(value)
  }
  for (const entry of record.completedConditions ?? []) pushText(entry)
  pushText(record.condition)
  pushText(record.loopObjective)
  for (const entry of record.loopHistory ?? []) {
    pushText(entry.condition)
    pushText(entry.summary)
    pushText(entry.reason)
  }
  for (const entry of history) {
    pushText(entry.condition)
    pushText(entry.summary)
    pushText(entry.reason)
  }

  const completedNormalized = completedTexts.map((value) => normalizeCondition(value)).filter(Boolean)
  const completedHaystacks = completedNormalized.flatMap((value) => [value, normalizeDedupeKey(value)]).filter(Boolean)
  const completedDedupeKeys = new Set<string>(completedNormalized.map(normalizeDedupeKey).filter(Boolean))

  // Treat a backlog item as completed when any of its normalized id/dedupe keys appears in
  // completed conditions/history text (substring match), not only on exact key equality.
  const completedIds = new Set<string>()
  for (const item of inspected.backlog.items) {
    const keys = [item.id, ...(item.dedupeKeys ?? [])].map(normalizeDedupeKey).filter(Boolean)
    if (keys.some((key) => completedHaystacks.some((text) => text.includes(key)))) {
      completedIds.add(item.id)
      for (const key of keys) completedDedupeKeys.add(key)
    }
  }

  const selected = selectNextBacklogItem(inspected.backlog.items, {
    completedIds: [...completedIds],
    completedDedupeKeys: [...completedDedupeKeys],
  })
  if (!selected) return undefined

  // Opt-in marker feed: no field (or false) keeps the old hint byte-for-byte. When enabled,
  // candidates are de-duplicated against the ledger's ids/dedupe keys and completed text, then
  // bounded so one noisy scan cannot flood the planner prompt. They remain hints, never a gate.
  let candidates: ReturnType<typeof dedupeCandidates> = []
  if (inspected.backlog.todoFeed?.enabled === true) {
    try {
      candidates = dedupeCandidates(
        triageTrackedFiles(directory).candidates,
        inspected.backlog.items.flatMap((entry) => [entry.id, ...entry.dedupeKeys]),
        completedNormalized,
      ).slice(0, 8)
    } catch {
      // A non-git directory or an unreadable working tree must never break loop planning.
      candidates = []
    }
  }

  return {
    id: selected.id,
    title: selected.title,
    category: selected.category,
    priority: selected.priority,
    impact: selected.impact,
    risk: selected.risk,
    finding: selected.finding,
    improvement: selected.improvement,
    evidence: [...selected.evidence],
    ...(candidates.length ? { candidates } : {}),
  }
}


/**
 * Workstream XLV — the arming-side no-new-gap gate, shared by the planner re-arm boundary (loopAdvance) and the
 * initial /goal-loop arm (arm()). Returns the matched ledger entry on a hit (exact normalized repeat, or token
 * containment >= NEAR_DUP_CONTAINMENT / Jaccard >= NEAR_DUP_JACCARD against the normalized candidate), undefined otherwise. Never throws; the
 * empty candidate or an empty ledger can never match.
 */
export const completedLedgerHit = (candidate: string, ledger: ReadonlySet<string>): string | undefined => {
  const normalized = normalizeCondition(candidate)
  if (!normalized) return undefined
  const candidateTokens = tokensOf(normalized)
  for (const entry of ledger) {
    const entryNormalized = normalizeCondition(entry)
    if (!entryNormalized) continue
    if (entryNormalized === normalized) return entry
    if (candidateTokens.size > 0 && isNearDuplicate(candidateTokens, tokensOf(entryNormalized))) return entry
  }
  return undefined
}

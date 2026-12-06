/**
 * Read-only view of the coordinator's append-only advancement ledger (`.term/coordinator/advancement.jsonl`).
 * `merge-next` appends one verdict per merge attempt; records are pretty-printed JSON concatenated in a
 * stream, not strict JSONL, and a later record for a slug supersedes an earlier one.
 */
import { readFile } from "node:fs/promises"

export interface AdvancementCheck {
  readonly id: string
  readonly ok: string
  readonly detail?: string
  readonly fix?: string
}

export interface AdvancementRecord {
  readonly slug: string
  readonly verdict: string
  readonly checks: readonly AdvancementCheck[]
}

/**
 * Failed check ids of the latest advancement verdict recorded for `slug`, in checklist order.
 * `[]` when no verdict exists for the slug or the latest verdict is green — nothing known to fix.
 */
export function latestAdvancementFailure(records: readonly AdvancementRecord[], slug: string): string[] {
  let failed: string[] = []
  for (const record of records) {
    if (record.slug !== slug) continue
    failed = record.verdict === "yes" ? [] : record.checks.filter((check) => check.ok !== "yes").map((check) => check.id)
  }
  return failed
}

/** Parse a concatenated JSON stream of pretty-printed objects, skipping any malformed span. */
export function parseJsonStream(text: string): unknown[] {
  const values: unknown[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const ch = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === "{") { if (depth === 0) start = index; depth++; continue }
    if (ch === "}" && depth > 0) {
      depth--
      if (depth === 0 && start >= 0) {
        try { values.push(JSON.parse(text.slice(start, index + 1))) } catch { /* skip malformed span */ }
        start = -1
      }
    }
  }
  return values
}

function isAdvancementRecord(value: unknown): value is AdvancementRecord {
  if (typeof value !== "object" || value === null) return false
  const record = value as { slug?: unknown; verdict?: unknown; checks?: unknown }
  if (typeof record.slug !== "string" || typeof record.verdict !== "string" || !Array.isArray(record.checks)) return false
  return record.checks.every((check) =>
    typeof check === "object" && check !== null && typeof (check as { id?: unknown }).id === "string",
  )
}

/**
 * Read and sanitize the advancement ledger; a missing file or malformed entry yields no records.
 * Any other read failure also yields no records (callers must never throw), but surfaces through
 * `onError` first — an unreadable ledger must not read as "no verdict recorded", or the standby
 * watcher re-sends a bare merge-now wake against checks that already failed, with no trace.
 * A throwing `onError` hook is fenced off, mirroring the store's error hook.
 */
export async function readAdvancementLedger(
  ledgerPath: string,
  onError?: (error: unknown) => void,
): Promise<AdvancementRecord[]> {
  let text: string
  try {
    text = await readFile(ledgerPath, "utf8")
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      try {
        onError?.(error)
      } catch {
        // A throwing error hook must not break the read path.
      }
    }
    return []
  }
  return parseJsonStream(text).filter(isAdvancementRecord).map((record) => ({
    slug: record.slug,
    verdict: record.verdict,
    checks: record.checks.map((check) => ({
      id: check.id,
      ok: typeof check.ok === "string" ? check.ok : "",
      ...(typeof check.detail === "string" ? { detail: check.detail } : {}),
      ...(typeof check.fix === "string" ? { fix: check.fix } : {}),
    })),
  }))
}

/**
 * Read-only view of the coordinator's append-only advancement ledger (`.goal-loop/coordinator/advancement.jsonl`).
 * `merge-next` appends one verdict per merge attempt; records are pretty-printed JSON concatenated in a
 * stream, not strict JSONL, and a later record for a slug supersedes an earlier one.
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { provesAbsence } from "../foundation/presence.ts"
import { isArray, isRecord } from "../foundation/record.ts"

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

/** Parse a concatenated JSON stream of pretty-printed objects, skipping any malformed span (each one reported through `onMalformedSpan` when given). */
export function parseJsonStream(text: string, onMalformedSpan?: () => void): unknown[] {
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
        try {
          values.push(JSON.parse(text.slice(start, index + 1)))
        } catch {
          // Skip the malformed span, but count it: a dropped span may hold the latest verdict.
          try { onMalformedSpan?.() } catch { /* a throwing hook must not break the parse */ }
        }
        start = -1
      }
    }
  }
  if (depth > 0) {
    // An unterminated final object may hold the latest verdict; report it like any other dropped span.
    try { onMalformedSpan?.() } catch { /* a throwing hook must not break the parse */ }
  }
  return values
}

function isAdvancementRecord(value: unknown): value is AdvancementRecord {
  if (!isRecord(value)) return false
  const record = value as { slug?: unknown; verdict?: unknown; checks?: unknown }
  if (typeof record.slug !== "string" || typeof record.verdict !== "string" || !isArray(record.checks)) return false
  return record.checks.every((check) =>
    isRecord(check) && typeof check.id === "string",
  )
}

/**
 * Default byte window for the standby tick's ledger read. The ledger is append-only and grows with
 * every merge attempt, so reading only its tail keeps the 2s tick cost bounded.
 */
const ADVANCEMENT_TAIL_MAX_BYTES = 256 * 1024

/**
 * At most the last `maxBytes` of the ledger, aligned to a record boundary. Records may be
 * pretty-printed JSON or compact JSONL; top-level objects start with "{" in column 0. The byte
 * before the window distinguishes an exact record start from a partial first line.
 * A window holding no boundary (one record larger than the window) falls back to the whole file.
 */
function readLedgerWindow(ledgerPath: string, maxBytes: number): string {
  const size = statSync(ledgerPath).size
  if (maxBytes <= 0 || size <= maxBytes) return readFileSync(ledgerPath, "utf8")
  const fd = openSync(ledgerPath, "r")
  try {
    const windowStart = size - maxBytes
    // Include one lookbehind byte so an exact record start is not discarded as a partial line.
    const buf = Buffer.alloc(maxBytes + 1)
    const read = readSync(fd, buf, 0, maxBytes + 1, windowStart - 1)
    const window = buf.subarray(1, read).toString("utf8")
    const startsAtRecord = buf.toString("utf8", 0, 2) === "\n{"
    let lines: string[]
    if (startsAtRecord) {
      lines = window.split("\n")
    } else {
      const firstNewline = window.indexOf("\n")
      if (firstNewline === -1) return readFileSync(ledgerPath, "utf8")
      lines = window.slice(firstNewline + 1).split("\n")
    }
    const start = lines.findIndex((line) => line.startsWith("{"))
    return start === -1 ? readFileSync(ledgerPath, "utf8") : lines.slice(start).join("\n")
  } finally {
    closeSync(fd)
  }
}

/**
 * Read and sanitize the advancement ledger tail; a missing file or malformed entry yields no records.
 * The read is bounded to the recent window (latest verdicts live there), so the standby tick does not
 * rescan the whole append-only ledger forever.
 * Any other read failure also yields no records (callers must never throw), but surfaces through
 * `onError` first — an unreadable ledger must not read as "no verdict recorded", or the standby
 * watcher re-sends a bare merge-now wake against checks that already failed, with no trace.
 * A throwing `onError` hook is fenced off, mirroring the store's error hook.
 */
export async function readAdvancementLedger(
  ledgerPath: string,
  onError?: (error: unknown) => void,
  maxBytes = ADVANCEMENT_TAIL_MAX_BYTES,
): Promise<AdvancementRecord[]> {
  // Fenced error-hook call shared by the read-failure and dropped-record paths.
  const report = (error: unknown): void => {
    try {
      onError?.(error)
    } catch {
      // A throwing error hook must not break the read path.
    }
  }
  let text: string
  try {
    text = readLedgerWindow(ledgerPath, maxBytes)
  } catch (error) {
    if (!provesAbsence(error)) report(error)
    return []
  }
  let droppedSpans = 0
  const values = parseJsonStream(text, () => { droppedSpans++ })
  const records = values.filter(isAdvancementRecord)
  // A malformed span or a shape-invalid record may hold the latest verdict for a slug: folding
  // it away read as "no verdict recorded" and re-sent a bare merge-now wake, with no trace.
  if (droppedSpans > 0 || records.length !== values.length) {
    report(new Error(`advancement ledger has invalid shape: ${droppedSpans} malformed span(s), ${values.length - records.length} shape-invalid record(s) dropped`))
  }
  return records.map((record) => ({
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

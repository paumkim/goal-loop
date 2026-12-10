#!/usr/bin/env bun
/**
 * backlog-harvest: turn actionable TODO/FIXME/HACK/XXX markers into live backlog items.
 *
 * Dry-run by default: `bun script/diag/backlog-harvest.ts` prints what would be added.
 * `bun script/diag/backlog-harvest.ts --apply` upserts new candidates into
 * docs/improvement-backlog.json (created empty when missing) and rewrites it atomically.
 * Existing items win: a candidate whose id or dedupe key is already present is skipped,
 * never reopened or overwritten, so --apply is idempotent.
 * `--candidates` is the read-only belt feeder: it prints the ledger's open items plus the
 * markers --apply would add, one per line, and writes nothing — the work cycle's empty-belt
 * step consumes this instead of re-reading the tree.
 *
 * The classifier lives in src/core/telemetry/todo-candidates.ts; this script only writes.
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { triageTrackedFiles, type TodoCandidate } from "../../src/core/telemetry/todo-candidates.ts"

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/** Detection probe: true when present or presence-unknown; the following read then fails loudly. */
const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path)
    return true
  } catch (error) {
    return !provesAbsence(error)
  }
}

export interface BacklogItem {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly priority: number
  readonly impact: string
  readonly risk: string
  readonly status: string
  readonly finding: string
  readonly improvement: string
  readonly evidence: readonly string[]
  readonly dedupeKeys: readonly string[]
  readonly related: readonly string[]
}

export interface BacklogLedger {
  version: number
  updatedAt: string
  description: string
  items: BacklogItem[]
}

const LEDGER_DESCRIPTION =
  "Live improvement backlog. Items are added by script/diag/backlog-harvest.ts --apply from TODO/FIXME/HACK/XXX/BUG/OPTIMIZE markers and may be edited by hand; the frozen historical ledger is specs/archive/improvement-backlog.json."

const PRIORITY_BY_MARKER: Record<TodoCandidate["marker"], number> = {
  FIXME: 2,
  BUG: 2,
  TODO: 3,
  HACK: 3,
  XXX: 4,
  OPTIMIZE: 4,
}

/** Slug matching normalizeDedupeKey in todo-candidates.ts, so path+payload keys compare equal across harvests. */
const slugify = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

export function candidateToItem(candidate: TodoCandidate): BacklogItem {
  const location = `${candidate.path}:${candidate.line}`
  return {
    id: candidate.id,
    title: candidate.payload.length > 80 ? `${candidate.payload.slice(0, 79).trimEnd()}…` : candidate.payload,
    category: "todo-marker",
    priority: PRIORITY_BY_MARKER[candidate.marker],
    impact: "low",
    risk: "low",
    status: "open",
    finding: `${candidate.marker} at ${location}: ${candidate.payload}`,
    improvement: candidate.payload,
    evidence: [location],
    // The second key has no line number, so a marker that moves lines still dedupes.
    dedupeKeys: [candidate.id, slugify(`${candidate.path} ${candidate.payload}`)],
    related: [],
  }
}

/** Append items whose id/dedupeKeys are all new; returns the new ledger and how many were added. */
export function upsertItems(ledger: BacklogLedger, candidates: readonly TodoCandidate[]): { ledger: BacklogLedger; added: number } {
  const seen = new Set<string>()
  const existingItems = Array.isArray(ledger.items) ? ledger.items : []
  for (const item of existingItems) {
    if (item === null || typeof item !== "object") continue
    if (typeof item.id === "string") seen.add(slugify(item.id))
    const keys: unknown = (item as { dedupeKeys?: unknown }).dedupeKeys
    if (Array.isArray(keys)) {
      for (const key of keys) {
        if (typeof key === "string") seen.add(slugify(key))
      }
    }
  }
  const items = [...existingItems]
  let added = 0
  for (const candidate of candidates) {
    const item = candidateToItem(candidate)
    const keys = [item.id, ...item.dedupeKeys].map(slugify)
    if (keys.some((key) => seen.has(key))) continue
    keys.forEach((key) => seen.add(key))
    items.push(item)
    added++
  }
  return { ledger: { ...ledger, items }, added }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Load the ledger, treating a missing file as empty. Malformed JSON fails loudly instead of being overwritten. */
export function loadLedger(path: string): BacklogLedger {
  if (!presentOrUnknown(path)) {
    return { version: 1, updatedAt: new Date().toISOString(), description: LEDGER_DESCRIPTION, items: [] }
  }
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
    throw new Error(`invalid backlog ledger at ${path}: expected an object with an items array`)
  }
  for (const item of parsed.items) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.status !== "string") {
      throw new Error(`invalid backlog ledger at ${path}: every item needs string id and status`)
    }
    if ("dedupeKeys" in item && item.dedupeKeys !== undefined) {
      if (!Array.isArray(item.dedupeKeys) || item.dedupeKeys.some((key) => typeof key !== "string")) {
        throw new Error(`invalid backlog ledger at ${path}: every item dedupeKeys must be an array of strings`)
      }
    }
  }
  return parsed as unknown as BacklogLedger
}

/** Write via a sibling temp file + rename so a crash mid-write cannot truncate the ledger. */
export function saveLedger(path: string, ledger: BacklogLedger): void {
  // A looped ledger must fail loudly here: the temp+rename below would otherwise
  // replace the symlink itself instead of writing through it. A dangling link
  // (ENOENT) holds no bytes, so renaming over it loses nothing.
  try {
    statSync(path)
  } catch (error) {
    if (!provesAbsence(error)) throw error
  }
  // loadLedger treats a missing ledger as empty, so the first save in a tree with no
  // docs/ yet creates its home instead of dying on the temp write with a raw ENOENT.
  // The looped-ledger refusal above runs first, so a looped parent still fails loudly here.
  mkdirSync(dirname(path), { recursive: true })
  const stamped = { ...ledger, updatedAt: new Date().toISOString() }
  const tempPath = `${path}.tmp`
  writeFileSync(tempPath, `${JSON.stringify(stamped, null, 2)}\n`)
  renameSync(tempPath, path)
}

export function ledgerPath(root: string): string {
  return join(root, "docs", "improvement-backlog.json")
}

/**
 * Harvest tracked markers under root into the ledger at path.
 * Without apply, nothing is written and `added` reports what --apply would add.
 */
export function harvest(
  root: string,
  path: string,
  apply: boolean,
  onError?: (error: unknown) => void,
): { added: number; candidates: number } {
  const { candidates } = triageTrackedFiles(root, onError)
  const current = loadLedger(path)
  const result = upsertItems(current, candidates)
  if (apply && result.added > 0) saveLedger(path, result.ledger)
  return { added: result.added, candidates: candidates.length }
}

/**
 * The belt feeder's read: ledger items still open, plus the tracked markers --apply would
 * add (upsertItems only appends, so the fresh tail is exactly the not-yet-ledgered set).
 * Writes nothing. `triage` is injectable for tests; production defaults to the tracked scan.
 */
export function listCandidates(
  root: string,
  path: string,
  onError?: (error: unknown) => void,
  triage: (root: string, onError?: (error: unknown) => void) => ReturnType<typeof triageTrackedFiles> = triageTrackedFiles,
): { open: BacklogItem[]; fresh: BacklogItem[] } {
  const current = loadLedger(path)
  const existing = Array.isArray(current.items) ? current.items : []
  const { candidates } = triage(root, onError)
  const fresh = upsertItems(current, candidates).ledger.items.slice(existing.length)
  return { open: existing.filter((item) => item.status === "open"), fresh }
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..")
  const argv = process.argv.slice(2)
  const usage = "usage: bun script/diag/backlog-harvest.ts [--apply|--candidates]"
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage)
    process.exit(0)
  }
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--apply" && argv[0] !== "--candidates")) {
    console.error(usage)
    process.exit(2)
  }
  const path = ledgerPath(root)
  const warn = (error: unknown): void => console.error(`warning: skipped unreadable tracked file: ${String(error)}`)
  try {
    if (argv[0] === "--candidates") {
      const { open, fresh } = listCandidates(root, path, warn)
      const line = (tag: string, item: BacklogItem): string => `${tag} ${item.id}: ${item.title.replace(/\s+/g, " ").trim()}`
      for (const item of open) console.log(line("open", item))
      for (const item of fresh) console.log(line("new", item))
      console.log(`candidates: ${open.length} open, ${fresh.length} new`)
    } else {
      const apply = argv[0] === "--apply"
      const { added, candidates } = harvest(root, path, apply, warn)
      console.log(`backlog harvest: ${candidates} actionable marker(s), ${added} new item(s)`)
      console.log(apply ? `wrote ${path}` : `dry run — re-run with --apply to write ${path}`)
    }
  } catch (error) {
    console.error(`backlog-harvest: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

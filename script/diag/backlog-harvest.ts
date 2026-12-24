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
 * step consumes this instead of re-reading the tree. Open items come in triage order
 * (agent/research first, then priority ascending, so 1 is highest), and `--limit <n>`
 * bounds the output to at most n lines, open items first.
 * `--add <json|file|->` files one hand-written item: the JSON (inline, a file path, or stdin
 * with `-`) is validated, then upserted by id/dedupe key, so an existing item is replaced in
 * place and a finding can be amended or closed.
 *
 * The classifier lives in src/core/telemetry/todo-candidates.ts; this script only writes.
 */
import { mkdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { triageTrackedFiles, type TodoCandidate } from "../../src/core/telemetry/todo-candidates.ts"

const MAX_STDIN_BYTES = 64 * 1024

/** Read at most the limit plus one byte so an unbounded stdin never grows the heap. */
const readStdinBounded = (): string => {
  const buffer = Buffer.alloc(MAX_STDIN_BYTES + 1)
  let length = 0
  while (length < buffer.length) {
    const count = readSync(0, buffer, length, buffer.length - length, null)
    if (count === 0) break
    length += count
  }
  if (length > MAX_STDIN_BYTES) throw new Error(`stdin exceeds ${MAX_STDIN_BYTES} bytes`)
  return buffer.toString("utf8", 0, length)
}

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
  /** Provenance of a filed item: who reported it and where from. Absent on hand-written items. */
  readonly source?: string
  readonly reporter?: string
  readonly context?: string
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
    source: "marker",
  }
}

/** Append items whose id/dedupeKeys are all new; returns the new ledger and how many were added. */
export function upsertItems(ledger: BacklogLedger, candidates: readonly TodoCandidate[]): { ledger: BacklogLedger; added: number } {
  const seen = new Set<string>()
  const addSeenKey = (value: unknown): void => {
    if (typeof value !== "string") return
    const key = slugify(value)
    if (key !== "") seen.add(key)
  }
  const existingItems = Array.isArray(ledger.items) ? ledger.items : []
  for (const item of existingItems) {
    if (item === null || typeof item !== "object") continue
    addSeenKey(item.id)
    const keys: unknown = (item as { dedupeKeys?: unknown }).dedupeKeys
    if (Array.isArray(keys)) {
      for (const key of keys) addSeenKey(key)
    }
  }
  const items = [...existingItems]
  let added = 0
  for (const candidate of candidates) {
    const item = candidateToItem(candidate)
    const keys = [item.id, ...item.dedupeKeys].map(slugify).filter((key) => key !== "")
    if (keys.length === 0 || keys.some((key) => seen.has(key))) continue
    keys.forEach((key) => seen.add(key))
    items.push(item)
    added++
  }
  return { ledger: { ...ledger, items }, added }
}

/** Identity keys of one item, normalized like upsertItems so ids and dedupeKeys compare equal. */
const itemKeys = (item: BacklogItem): string[] =>
  [item.id, ...(Array.isArray(item.dedupeKeys) ? item.dedupeKeys : [])].map(slugify).filter((key) => key !== "")

/**
 * Insert or replace one explicitly filed item. A matching id/dedupe key replaces the existing
 * item in place (so a finding can be amended or closed); otherwise the item is appended.
 * Unlike harvest, this is explicit intent: an existing done item may be updated.
 */
export function upsertItem(ledger: BacklogLedger, item: BacklogItem): { ledger: BacklogLedger; action: "added" | "updated" } {
  const keys = new Set(itemKeys(item))
  if (keys.size === 0) throw new Error("backlog item must have a non-empty normalized identity")
  const items = Array.isArray(ledger.items) ? [...ledger.items] : []
  const index = items.findIndex((existing) => itemKeys(existing).some((key) => keys.has(key)))
  if (index === -1) {
    items.push(item)
    return { ledger: { ...ledger, items }, action: "added" }
  }
  items[index] = item
  return { ledger: { ...ledger, items }, action: "updated" }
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

const ITEM_FIELDS = new Set(["id", "title", "category", "priority", "impact", "risk", "status", "finding", "improvement", "evidence", "dedupeKeys", "related", "source", "reporter", "context"])
const LEVELS = new Set(["low", "medium", "high"])
const STATUSES = new Set(["open", "done"])

const itemString = (record: Record<string, unknown>, field: string, fallback?: string): string => {
  const value = record[field] === undefined ? fallback : record[field]
  if (typeof value !== "string" || value.trim() === "") throw new Error(`backlog item "${field}" must be a non-empty string`)
  return value
}

const itemStrings = (record: Record<string, unknown>, field: string): string[] => {
  const value = record[field]
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`backlog item "${field}" must be an array of strings`)
  }
  return value
}

/** Provenance is optional, but a present field is a real string: "" would read as reported-but-unknown. */
const itemOptionalString = (record: Record<string, unknown>, field: string): string | undefined => {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.trim() === "") throw new Error(`backlog item "${field}" must be a non-empty string when present`)
  return value
}

/**
 * Validate one hand-filed item and fill the defaults. Unknown fields are rejected: a typo
 * ("improvements") would otherwise file an item that silently misses the field.
 */
export function parseItem(value: unknown): BacklogItem {
  if (!isRecord(value)) throw new Error("backlog item must be a JSON object")
  const extra = Object.keys(value).find((field) => !ITEM_FIELDS.has(field))
  if (extra !== undefined) throw new Error(`backlog item has unknown field: "${extra}"`)
  const priority = value.priority ?? 3
  if (typeof priority !== "number" || !Number.isInteger(priority) || priority < 1 || priority > 4) {
    throw new Error('backlog item "priority" must be an integer 1-4')
  }
  const level = (field: string): string => {
    const text = itemString(value, field, "medium")
    if (!LEVELS.has(text)) throw new Error(`backlog item "${field}" must be one of ${[...LEVELS].join(", ")}`)
    return text
  }
  const status = itemString(value, "status", "open")
  if (!STATUSES.has(status)) throw new Error(`backlog item "status" must be one of ${[...STATUSES].join(", ")}`)
  const source = itemOptionalString(value, "source")
  const reporter = itemOptionalString(value, "reporter")
  const context = itemOptionalString(value, "context")
  return {
    id: itemString(value, "id"),
    title: itemString(value, "title"),
    category: itemString(value, "category", "manual"),
    priority,
    impact: level("impact"),
    risk: level("risk"),
    status,
    finding: itemString(value, "finding"),
    improvement: itemString(value, "improvement"),
    evidence: itemStrings(value, "evidence"),
    dedupeKeys: itemStrings(value, "dedupeKeys"),
    related: itemStrings(value, "related"),
    ...(source === undefined ? {} : { source }),
    ...(reporter === undefined ? {} : { reporter }),
    ...(context === undefined ? {} : { context }),
  }
}

/** Parse, upsert and save one hand-filed item. */
export function addItem(path: string, raw: unknown): { action: "added" | "updated"; id: string } {
  const item = parseItem(raw)
  const { ledger, action } = upsertItem(loadLedger(path), item)
  saveLedger(path, ledger)
  return { action, id: item.id }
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
 * Triage order for open items: filed agent/research reports first (they carry live provenance
 * and are the cheapest to act on), then priority ascending (1 is highest), then id. A stable
 * order keeps the belt output diffable and stops a low-priority marker from burying a filed report.
 */
export function triageOrder(items: readonly BacklogItem[]): BacklogItem[] {
  const filedRank = (item: BacklogItem): number => (item.source === "agent" || item.source === "research" ? 0 : 1)
  // Equal ids use code-unit order so belt output is stable across locales.
  return [...items].sort((a, b) => filedRank(a) - filedRank(b) || a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * The belt feeder's read: ledger items still open, plus the tracked markers --apply would
 * add (upsertItems only appends, so the fresh tail is exactly the not-yet-ledgered set).
 * Open items come back in triage order. Writes nothing. `triage` is injectable for tests;
 * production defaults to the tracked scan.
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
  return { open: triageOrder(existing.filter((item) => item.status === "open")), fresh }
}

/** Lines --candidates prints before the caller asks for more: the belt reads this in context. */
const DEFAULT_CANDIDATE_LINES = 20

if (import.meta.main) {
  let root = join(import.meta.dir, "..", "..")
  let limit: number | "all" | undefined
  const raw = process.argv.slice(2)
  const usage = "usage: bun script/diag/backlog-harvest.ts [--root <dir>] [--apply|--candidates [--limit <n|all>]|--add <json|file|->]"
  const help = [
    usage,
    "  --candidates     the belt feeder: open items in triage order (agent/research first, then",
    "                   priority ascending, so 1 is highest), then not-yet-ledgered markers.",
    `  --limit <n|all>  with --candidates: print at most n lines (default ${DEFAULT_CANDIDATE_LINES}), open items`,
    "                   first; `all` removes the bound.",
    "  --apply          upsert marker candidates into the ledger (idempotent; existing items win).",
    "  --add <item>     file one hand-written JSON item (inline, a file path, or - for stdin).",
    "  --root <dir>     project root to read and write (default: this checkout).",
  ].join("\n")
  if (raw.length === 1 && (raw[0] === "-h" || raw[0] === "--help")) {
    console.log(help)
    process.exit(0)
  }
  const positiveInt = (flag: string, value: string): number => {
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed <= 0) {
      console.error(`error: ${flag} must be a positive integer`)
      process.exit(2)
    }
    return parsed
  }
  const argv: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const arg = raw[i] ?? ""
    if (arg === "--root" || arg === "--limit") {
      const value = raw[i + 1]
      if (!value || value.startsWith("--")) {
        console.error(`error: ${arg} requires a value`)
        process.exit(2)
      }
      if (arg === "--root") root = value
      else limit = value === "all" ? "all" : positiveInt(arg, value)
      i++
      continue
    }
    if (arg.startsWith("--root=")) {
      const value = arg.slice("--root=".length)
      if (!value) {
        console.error("error: --root requires a directory value")
        process.exit(2)
      }
      root = value
      continue
    }
    if (arg.startsWith("--limit=")) {
      const value = arg.slice("--limit=".length)
      limit = value === "all" ? "all" : positiveInt("--limit", value)
      continue
    }
    argv.push(arg)
  }
  const [mode, source] = argv
  const valid = argv.length === 0 || ((mode === "--apply" || mode === "--candidates") ? argv.length === 1 : mode === "--add" ? argv.length === 2 : false)
  if (!valid) {
    console.error(usage)
    process.exit(2)
  }
  if (limit !== undefined && mode !== "--candidates") {
    console.error("error: --limit only applies to --candidates")
    process.exit(2)
  }
  const path = ledgerPath(root)
  const warn = (error: unknown): void => console.error(`warning: skipped unreadable tracked file: ${String(error)}`)
  try {
    if (mode === "--add") {
      const input = source ?? ""
      const text = input === "-" ? readStdinBounded() : input.trimStart().startsWith("{") ? input : readFileSync(input, "utf8")
      const { action, id } = addItem(path, JSON.parse(text))
      console.log(`backlog add: ${action} ${id}`)
      console.log(`wrote ${path}`)
    } else if (mode === "--candidates") {
      const { open, fresh } = listCandidates(root, path, warn)
      const budget = limit === "all" ? Infinity : limit ?? DEFAULT_CANDIDATE_LINES
      const shownOpen = open.slice(0, budget)
      const shownFresh = fresh.slice(0, Math.max(0, budget - shownOpen.length))
      const line = (tag: string, item: BacklogItem): string => `${tag} ${item.id}: ${item.title.replace(/\s+/g, " ").trim()}`
      for (const item of shownOpen) console.log(line("open", item))
      for (const item of shownFresh) console.log(line("new", item))
      const shown = shownOpen.length + shownFresh.length
      const total = open.length + fresh.length
      const bound = shown < total ? ` (showing ${shown} of ${total}; --limit <n|all> to see more)` : ""
      console.log(`candidates: ${open.length} open, ${fresh.length} new${bound}; priority 1 is highest, agent/research items first`)
    } else {
      const apply = mode === "--apply"
      const { added, candidates } = harvest(root, path, apply, warn)
      console.log(`backlog harvest: ${candidates} actionable marker(s), ${added} new item(s)`)
      console.log(apply ? `wrote ${path}` : `dry run — re-run with --apply to write ${path}`)
    }
  } catch (error) {
    console.error(`backlog-harvest: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

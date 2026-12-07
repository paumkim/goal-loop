#!/usr/bin/env bun
/**
 * diagnostics-summary: read-only report over .term/goal-loop/diagnostics/*.json.
 *
 * Every repeated-failure escalation persists an artifact there. This turns the raw trail into the
 * recurring patterns it contains: how many artifacts, which signatures/streak counts recur, which
 * conditions and verdict reasons dominate, and how recent the trail is. It never writes and never
 * deletes — the artifacts stay the durable evidence behind the report.
 *
 * Usage: bun script/diag/diagnostics-summary.ts [directory]
 *   Defaults to <repo>/ .term/goal-loop/diagnostics (repo root inferred from this script's location).
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

interface DiagnosticArtifact {
  readonly signature?: string
  readonly count?: number
  readonly kind?: string
  readonly verdictReason?: string
  readonly condition?: string
  readonly at?: string
  readonly turn?: number
  readonly sessionID?: string
}

interface PatternRow {
  readonly key: string
  readonly count: number
}

interface DiagnosticsSummary {
  readonly total: number
  readonly kinds: readonly PatternRow[]
  readonly signatures: readonly PatternRow[]
  readonly conditions: readonly PatternRow[]
  readonly reasons: readonly PatternRow[]
  readonly latestAt?: string
}

const TOP = 10

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/** Empty for a missing directory. Unparseable files are skipped: one bad artifact must not hide the rest. */
export function loadArtifacts(dir: string, onSkipped?: (file: string, error: unknown) => void): DiagnosticArtifact[] {
  try {
    statSync(dir)
  } catch (error) {
    if (provesAbsence(error)) return []
    throw error
  }
  const out: DiagnosticArtifact[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue
    const file = join(dir, name)
    let parsedArtifact: unknown
    try {
      parsedArtifact = JSON.parse(readFileSync(file, "utf8"))
    } catch (error) {
      // A truncated artifact is not a pattern; skip it. A file vanishing between
      // readdir and read (ENOENT/ENOTDIR) is a race, not a corrupt artifact.
      if (!provesAbsence(error)) onSkipped?.(file, error)
      continue
    }
    if (parsedArtifact === null || typeof parsedArtifact !== "object" || Array.isArray(parsedArtifact)) {
      onSkipped?.(file, new Error(`invalid shape in diagnostic artifact ${file}: expected an object`))
      continue
    }
    const record = parsedArtifact as Record<string, unknown>
    const clean: DiagnosticArtifact = {
      ...(typeof record.signature === "string" ? { signature: record.signature } : {}),
      ...(typeof record.kind === "string" ? { kind: record.kind } : {}),
      ...(typeof record.verdictReason === "string" ? { verdictReason: record.verdictReason } : {}),
      ...(typeof record.condition === "string" ? { condition: record.condition } : {}),
      ...(typeof record.at === "string" ? { at: record.at } : {}),
      ...(typeof record.count === "number" && Number.isFinite(record.count) ? { count: record.count } : {}),
      ...(typeof record.turn === "number" && Number.isFinite(record.turn) ? { turn: record.turn } : {}),
    }
    out.push(clean)
  }
  return out
}

function tally(values: readonly (string | undefined)[]): PatternRow[] {
  const counts = new Map<string, number>()
  for (const value of values) {
    const key = typeof value === "string" ? value.trim() : ""
    if (!key) continue
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  // Equal counts tiebreak by code-unit order, not localeCompare: ICU collation is locale-dependent
  // (case ranks differently per locale), so the same trail could order differently on different
  // machines. Matches sortedCounts in outcome-telemetry and byNewest in session-reports.
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** Group by a stable key so repeated escalations collapse into one row with their file count. */
export function summarizeArtifacts(artifacts: readonly DiagnosticArtifact[]): DiagnosticsSummary {
  const field = (artifact: DiagnosticArtifact, key: "kind" | "signature" | "condition" | "verdictReason"): string | undefined => {
    if (artifact === null || typeof artifact !== "object") return undefined
    const fieldValue: unknown = artifact[key]
    return typeof fieldValue === "string" ? fieldValue : undefined
  }
  const latest = artifacts
    .map((a) => (a !== null && typeof a === "object" && typeof a.at === "string" ? a.at : ""))
    .filter(Boolean)
    .sort()
    .at(-1)
  return {
    total: artifacts.length,
    kinds: tally(artifacts.map((a) => field(a, "kind"))),
    signatures: tally(artifacts.map((a) => field(a, "signature"))),
    conditions: tally(artifacts.map((a) => field(a, "condition"))),
    reasons: tally(artifacts.map((a) => field(a, "verdictReason"))),
    ...(latest ? { latestAt: latest } : {}),
  }
}

function formatRows(title: string, rows: readonly PatternRow[]): string[] {
  if (!rows.length) return []
  const lines = [`${title}:`]
  for (const { key, count } of rows.slice(0, TOP)) lines.push(`  ${String(count).padStart(4)}  ${key}`)
  if (rows.length > TOP) lines.push(`  ... ${rows.length - TOP} more`)
  return lines
}

export function formatSummary(summary: DiagnosticsSummary, dir: string): string {
  const lines = [
    `diagnostics: ${dir}`,
    `artifacts: ${summary.total}${summary.total === 0 ? " — no repeated-failure diagnostics recorded" : ""}`,
  ]
  if (!summary.total) return lines.join("\n")
  lines.push(...formatRows("by kind", summary.kinds), ...formatRows("top signatures", summary.signatures))
  lines.push(...formatRows("top conditions", summary.conditions), ...formatRows("top verdict reasons", summary.reasons))
  if (summary.latestAt) lines.push(`latest: ${summary.latestAt}`)
  return lines.join("\n")
}

function main(): void {
  const argv = process.argv.slice(2)
  const usage = "usage: bun script/diag/diagnostics-summary.ts [directory]"
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage)
    return
  }
  if (argv.length > 1 || (argv[0]?.startsWith("-") ?? false)) {
    console.error(usage)
    process.exit(2)
  }
  const dir = argv[0] ?? join(import.meta.dir, "..", "..", ".term", "goal-loop", "diagnostics")
  const artifacts = loadArtifacts(dir, (file, error) => {
    console.error(`warning: skipped diagnostic artifact ${file}: ${error instanceof Error ? error.message : String(error)}`)
  })
  process.stdout.write(formatSummary(summarizeArtifacts(artifacts), dir) + "\n")
}

if (import.meta.main) main()

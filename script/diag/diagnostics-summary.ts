#!/usr/bin/env bun
/**
 * diagnostics-summary: read-only report over the runtime state kept at the main checkout.
 *
 * Two halves, both read-only:
 * - .goal-loop/diagnostics/*.json: every repeated-failure escalation persists an artifact there.
 *   This turns the raw trail into the recurring patterns it contains: how many artifacts, which
 *   signatures/streak counts recur, which conditions and verdict reasons dominate, and how recent
 *   the trail is.
 * - .goal-loop/learnings.jsonl: the durable learning journal, summarized with the same pure
 *   aggregator the evaluator prompt uses (terminal outcomes, failure themes, time-to-green,
 *   recurring conditions) so the operator sees what the rotation would see.
 *
 * Runtime state is gitignored and written only at the MAIN checkout, so when this script runs from
 * a linked worktree it resolves the main root first: a worktree-local read would silently report an
 * empty history. It never writes and never deletes.
 *
 * Usage: bun script/diag/diagnostics-summary.ts [directory]
 *   With no argument, reports the main checkout's runtime state and names the resolved root.
 *   An explicit directory reports only that directory's diagnostic artifacts.
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { coordinatorRoot, findRepository } from "../../src/core/coordinator/git.ts"
import { readLearningEntriesTail } from "../../src/core/telemetry/learning-log.ts"
import { formatOutcomeTelemetry, summarizeOutcomeTelemetry } from "../../src/core/telemetry/outcome-telemetry.ts"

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

/** Empty for a missing directory (or a regular file in its place). Unparseable files are skipped: one bad artifact must not hide the rest. */
export function loadArtifacts(dir: string, onSkipped?: (file: string, error: unknown) => void): DiagnosticArtifact[] {
  try {
    statSync(dir)
  } catch (error) {
    if (provesAbsence(error)) return []
    throw error
  }
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (error) {
    // A regular file at dir stats fine but cannot be scandir'd (ENOTDIR proves
    // the same absence as a missing directory); anything else still throws.
    if (provesAbsence(error)) return []
    throw error
  }
  const out: DiagnosticArtifact[] = []
  for (const name of names) {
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

/**
 * The checkout that owns .goal-loop runtime state, even when `start` sits inside a linked worktree.
 * Mirrors the coordinator CLI's find_main_root through the shared git helpers: the main checkout is
 * where every runtime writer anchors, so a reader must resolve the same root or it sees nothing.
 */
export function resolveRuntimeRoot(start: string): string {
  const repository = findRepository(start)
  return repository ? coordinatorRoot(repository) : start
}

/** The runtime state paths the default report reads under one resolved root. */
export function runtimePaths(root: string): { readonly diagnostics: string; readonly learnings: string } {
  return {
    diagnostics: join(root, ".goal-loop", "diagnostics"),
    learnings: join(root, ".goal-loop", "learnings.jsonl"),
  }
}

/**
 * The learnings journal digest, over the bounded tail (the same window the evaluator gets), never
 * the whole file. A missing journal reads as "no entries"; an unreadable one surfaces `onError`
 * first while still printing the section, so an empty digest never masquerades as an empty history.
 */
export function formatLearningsDigest(file: string, onError?: (error: unknown) => void): string {
  const entries = readLearningEntriesTail(file, undefined, onError)
  const block = formatOutcomeTelemetry(summarizeOutcomeTelemetry(entries))
  return block ? `learnings: ${file}\n${block}` : `learnings: ${file} (no entries)`
}

/** Inputs for the default (no-argument) report. All paths come from one resolved runtime root. */
export interface RuntimeReport {
  readonly runtimeRoot: string
  readonly diagnosticsDir: string
  readonly learningsFile: string
  readonly onSkipped?: (file: string, error: unknown) => void
  readonly onJournalError?: (error: unknown) => void
}

/** The default report: the resolved root first, then the diagnostics summary and the journal digest. */
export function formatRuntimeReport(report: RuntimeReport): string {
  const artifacts = loadArtifacts(report.diagnosticsDir, report.onSkipped)
  return [
    `runtime root: ${report.runtimeRoot}`,
    formatSummary(summarizeArtifacts(artifacts), report.diagnosticsDir),
    formatLearningsDigest(report.learningsFile, report.onJournalError),
  ].join("\n")
}

function main(): void {
  const argv = process.argv.slice(2)
  const usage = "usage: bun script/diag/diagnostics-summary.ts [directory]"
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage)
    return
  }
  if (argv.length > 1 || argv[0]?.trim() === "" || (argv[0]?.startsWith("-") ?? false)) {
    console.error(usage)
    process.exit(2)
  }
  const warnSkipped = (file: string, error: unknown): void => {
    console.error(`warning: skipped diagnostic artifact ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (argv[0] !== undefined) {
    const artifacts = loadArtifacts(argv[0], warnSkipped)
    process.stdout.write(formatSummary(summarizeArtifacts(artifacts), argv[0]) + "\n")
    return
  }
  const runtimeRoot = resolveRuntimeRoot(join(import.meta.dir, "..", ".."))
  const paths = runtimePaths(runtimeRoot)
  const report = formatRuntimeReport({
    runtimeRoot,
    diagnosticsDir: paths.diagnostics,
    learningsFile: paths.learnings,
    onSkipped: warnSkipped,
    onJournalError: (error) => {
      console.error(`warning: learnings journal read failed: ${error instanceof Error ? error.message : String(error)}`)
    },
  })
  process.stdout.write(report + "\n")
}

if (import.meta.main) main()

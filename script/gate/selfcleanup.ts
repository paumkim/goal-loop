#!/usr/bin/env bun
/**
 * selfcleanup: the repo's manual housekeeping, automated in one idempotent command.
 *
 *   bun script/gate/selfcleanup.ts [--apply] [--only ledger,backlog,...]
 *   bun run selfcleanup        (same, with --apply)
 *
 * Dry-run by default (report only); `--apply` performs the safe, idempotent steps:
 * - ledger:   compact the append-only advancement ledger. The only reader already
 *             bounds its read to a 256 KiB tail, but nothing bounded the file (18k+
 *             lines and growing). Compaction keeps that aligned tail verbatim —
 *             reader-visible semantics are byte-identical — and moves the prefix
 *             verbatim to advancement.archive.jsonl beside it (itself tail-capped).
 *             merge-next preflight runs exactly this step under the merge lock.
 * - backlog:  `backlog-harvest --apply` upsert (idempotent, existing items win). The
 *             belt only ever ran the read-only --candidates, so new TODO markers were
 *             re-reported forever until a human remembered --apply.
 * - docs:     `docs-watch.ts once` (stamps + changelog) instead of remembering it
 *             after a docs commit; dry-run reports via the read-only `check`.
 * - compile:  rebuild dist/tui.js, but only when TUI sources actually changed.
 * - hygiene:  the clean-code hygiene script (error class only) over touched paths —
 *             previously memory-only before every submit.
 * - runtime:  remove diagnostics artifacts and handoff notes older than 30 days from
 *             the main checkout's .goal-loop. learnings.jsonl is never pruned here:
 *             its terminal lines are load-bearing for the store's prune-IDs rule.
 *
 * Deliberately NOT automated (unsafe to guess): releasing stale claimed leases (a
 * live-but-quiet session looks identical), deleting preserved-work refs or scratch
 * branches not contained in dev, cache clearing (script/diag/clear-caches.ts stays
 * dry-run-first by design), and any release push/tag.
 *
 * Exit: 0 when every selected step is ok/pending/fixed/skipped, 1 when a step failed
 * (spawn error, malformed backlog ledger, hygiene errors), 2 on bad usage. One step's
 * failure never stops the others; every step reports its own line.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { coordinatorRoot, findRepository } from "../../src/core/coordinator/git.ts"
import { harvest, ledgerPath } from "../diag/backlog-harvest.ts"

/** Tail window the ledger readers bound themselves to; compaction keeps exactly this window. */
export const LEDGER_TAIL_MAX_BYTES = 256 * 1024
/** The archive is history-only (no reader), so its oldest bytes are droppable past this cap. */
export const ADVANCEMENT_ARCHIVE_MAX_BYTES = 1024 * 1024
/** Diagnostics artifacts and handoff notes are regenerable/leads-only; 30 days is past any live use. */
export const RUNTIME_PRUNE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export const SELF_CLEANUP_STEPS = ["ledger", "backlog", "docs", "compile", "hygiene", "runtime"] as const
export type SelfCleanupStep = (typeof SELF_CLEANUP_STEPS)[number]

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

// --- advancement-ledger compaction (pure planning, fs in compactLedger) ---

/**
 * Char index where the aligned tail window (last `maxBytes`, first column-0 "{" line
 * after the partial first line) starts — the same alignment readLedgerWindow applies.
 * Undefined when the window holds no record boundary (one record larger than the window).
 */
export function alignedTailStart(text: string, maxBytes: number): number | undefined {
  const totalBytes = Buffer.byteLength(text)
  if (totalBytes <= maxBytes) return 0
  const window = Buffer.from(text, "utf8").subarray(totalBytes - maxBytes).toString("utf8")
  const firstNewline = window.indexOf("\n")
  if (firstNewline === -1) return undefined
  const lines = window.slice(firstNewline + 1).split("\n")
  const startLine = lines.findIndex((line) => line.startsWith("{"))
  if (startLine === -1) return undefined
  // The aligned suffix is an exact suffix of text (only the dropped partial first
  // line can differ), so its char length locates the boundary.
  return text.length - lines.slice(startLine).join("\n").length
}

/**
 * The compaction plan: keep the aligned tail (the only bytes any reader reads) and
 * archive the prefix before it, verbatim. Undefined when the ledger already fits the
 * tail window or holds no record boundary to align to.
 */
export function planLedgerCompaction(text: string): { readonly keep: string; readonly archive: string } | undefined {
  if (Buffer.byteLength(text) <= LEDGER_TAIL_MAX_BYTES) return undefined
  const tailStart = alignedTailStart(text, LEDGER_TAIL_MAX_BYTES)
  if (tailStart === undefined || tailStart === 0) return undefined
  return { keep: text.slice(tailStart), archive: text.slice(0, tailStart) }
}

/** Plain tail-trim for the archive file: everything from the aligned tail start onward. */
export function planTailTrim(text: string, maxBytes: number): string | undefined {
  if (Buffer.byteLength(text) <= maxBytes) return undefined
  const start = alignedTailStart(text, maxBytes)
  if (start === undefined || start === 0) return undefined
  const trimmed = text.slice(start)
  return trimmed.length === text.length ? undefined : trimmed
}

export type LedgerOutcome =
  | { readonly status: "skipped"; readonly reason: string }
  | { readonly status: "pending" | "fixed"; readonly keptBytes: number; readonly archivedBytes: number }

/**
 * Compact one ledger file. Apply order is temp-write → changed-check → archive append →
 * rename, so a ledger appended between read and rename aborts untouched (retried next
 * run) instead of losing the raced record; only a rename failure after the archive
 * append can duplicate archive lines, which is harmless history.
 */
export function compactLedger(ledgerPath: string, archivePath: string, apply: boolean): LedgerOutcome {
  let text: string
  try {
    text = readFileSync(ledgerPath, "utf8")
  } catch (error) {
    if (provesAbsence(error)) return { status: "skipped", reason: "no advancement ledger" }
    throw error
  }
  const plan = planLedgerCompaction(text)
  if (plan === undefined) return { status: "skipped", reason: "ledger already bounded" }
  const keptBytes = Buffer.byteLength(plan.keep)
  const archivedBytes = Buffer.byteLength(plan.archive)
  if (!apply) return { status: "pending", keptBytes, archivedBytes }
  const before = statSync(ledgerPath)
  const staged = `${ledgerPath}.compact.tmp`
  writeFileSync(staged, plan.keep)
  const after = statSync(ledgerPath)
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    rmSync(staged, { force: true })
    return { status: "skipped", reason: "ledger changed during compaction; will retry next run" }
  }
  appendFileSync(archivePath, plan.archive)
  trimArchiveFile(archivePath)
  renameSync(staged, ledgerPath)
  return { status: "fixed", keptBytes, archivedBytes }
}

function trimArchiveFile(archivePath: string): void {
  let text: string
  try {
    text = readFileSync(archivePath, "utf8")
  } catch (error) {
    if (provesAbsence(error)) return
    throw error
  }
  const trimmed = planTailTrim(text, ADVANCEMENT_ARCHIVE_MAX_BYTES)
  if (trimmed !== undefined) writeFileSync(archivePath, trimmed)
}

// --- runtime prune (old diagnostics + handoff notes in the main checkout) ---

/** Files under the runtime root past the retention age: diagnostics artifacts + handoff notes. */
export function planRuntimePrune(runtimeRoot: string, nowMs: number): string[] {
  const cutoff = nowMs - RUNTIME_PRUNE_MAX_AGE_MS
  const staleIn = (dir: string, pick: (name: string) => boolean): string[] => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch (error) {
      if (provesAbsence(error)) return []
      throw error
    }
    const stale: string[] = []
    for (const name of names) {
      if (!pick(name)) continue
      const path = join(dir, name)
      try {
        const stat = statSync(path)
        if (stat.isFile() && stat.mtimeMs < cutoff) stale.push(path)
      } catch (error) {
        if (!provesAbsence(error)) throw error
      }
    }
    return stale
  }
  return [
    ...staleIn(join(runtimeRoot, "diagnostics"), () => true),
    ...staleIn(runtimeRoot, (name) => name.startsWith("handoff-") && name.endsWith(".md")),
  ]
}

// --- touched paths, hygiene, spawns ---

/** Repo-relative paths with working-tree changes (staged, unstaged, untracked); [] outside a repo. */
export function touchedPaths(root: string): string[] {
  let out: string
  try {
    out = execFileSync("git", ["status", "--porcelain", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  } catch {
    return []
  }
  const paths = new Set<string>()
  let skipNext = false
  for (const entry of out.split("\0")) {
    if (skipNext) { skipNext = false; continue }
    if (entry.length < 4) continue
    // -z renames/copies emit two fields: "R  new" then the bare old path.
    if (entry[0] === "R" || entry[0] === "C") skipNext = true
    const path = entry.slice(3)
    if (path.length > 0) paths.add(path)
  }
  return [...paths].filter((path) => {
    try {
      return statSync(join(root, path)).isFile()
    } catch {
      return false
    }
  })
}

/** Hygiene script resolution: env override, then the coordinator cleancode config, then the shipped default. */
export function hygieneScriptOf(root: string, mainRoot: string, env: string | undefined): string {
  if (env) return env
  try {
    const config = JSON.parse(readFileSync(join(mainRoot, ".goal-loop", "coordinator", "config.json"), "utf8")) as { cleancode?: { hygieneScript?: unknown } }
    const configured = config.cleancode?.hygieneScript
    if (typeof configured === "string" && configured.length > 0) return join(root, configured)
  } catch {
    // No readable coordinator config: the shipped default below applies.
  }
  return join(root, ".agents", "skills", "clean-code-habits", "scripts", "code-hygiene.sh")
}

interface SpawnOutcome {
  readonly ok: boolean
  readonly tail: string
}

const runCommand = (root: string, argv: readonly string[]): SpawnOutcome => {
  const result = spawnSync(argv[0]!, argv.slice(1), { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  const stdout = typeof result.stdout === "string" ? result.stdout : ""
  const stderr = typeof result.stderr === "string" ? result.stderr : ""
  const tail = `${stdout}\n${stderr}`.split("\n").filter((line) => line.trim().length > 0).slice(-3).join(" | ")
  return { ok: result.status === 0, tail: result.error ? String(result.error) : tail }
}

// --- step orchestration ---

export interface SelfCleanupOptions {
  readonly root: string
  readonly mainRoot: string
  readonly apply: boolean
  readonly only: readonly SelfCleanupStep[]
  readonly env?: string
  readonly nowMs?: number
}

export interface SelfCleanupReport {
  readonly lines: readonly string[]
  readonly failed: boolean
}

const byteCount = (bytes: number): string => `${bytes} bytes`

export function runSelfcleanup(options: SelfCleanupOptions): SelfCleanupReport {
  const { root, mainRoot, apply, only } = options
  const nowMs = options.nowMs ?? Date.now()
  const lines: string[] = []
  let failed = false
  const step = (id: SelfCleanupStep, run: () => string): void => {
    if (!only.includes(id)) return
    try {
      lines.push(run())
    } catch (error) {
      failed = true
      lines.push(`${id}: FAILED — ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  step("ledger", () => {
    const ledger = join(mainRoot, ".goal-loop", "coordinator", "advancement.jsonl")
    const outcome = compactLedger(ledger, join(mainRoot, ".goal-loop", "coordinator", "advancement.archive.jsonl"), apply)
    if (outcome.status === "skipped") return `ledger: skipped — ${outcome.reason}`
    const verb = outcome.status === "fixed" ? "fixed" : "pending"
    return `ledger: ${verb} — keep ${byteCount(outcome.keptBytes)}, archive ${byteCount(outcome.archivedBytes)} to advancement.archive.jsonl`
  })

  step("backlog", () => {
    const { added } = harvest(root, ledgerPath(root), apply)
    if (added === 0) return "backlog: ok — no new marker items"
    return apply ? `backlog: fixed — upserted ${added} new item(s)` : `backlog: pending — ${added} new marker item(s) would be upserted`
  })

  step("docs", () => {
    if (!apply) {
      const outcome = runCommand(root, ["bun", "script/gate/docs-watch.ts", "check"])
      return outcome.ok ? "docs: ok — stamps/changelog fresh" : "docs: pending — stamps/changelog stale (apply runs docs-watch once)"
    }
    const outcome = runCommand(root, ["bun", "script/gate/docs-watch.ts", "once"])
    if (!outcome.ok) {
      failed = true
      return `docs: FAILED — docs-watch once failed (${outcome.tail})`
    }
    return "docs: fixed — refreshed stamps/changelog"
  })

  step("compile", () => {
    const tuiChanged = touchedPaths(root).some((path) => path === "src/tui.tsx" || path.startsWith("src/tui/"))
    if (!tuiChanged) return "compile: skipped — TUI sources unchanged"
    if (!apply) return "compile: pending — TUI sources changed (apply rebuilds dist/tui.js)"
    const outcome = runCommand(root, ["bun", "script/gate/build.ts"])
    if (!outcome.ok) {
      failed = true
      return `compile: FAILED — build failed (${outcome.tail})`
    }
    return "compile: fixed — rebuilt dist/tui.js"
  })

  step("hygiene", () => {
    const script = hygieneScriptOf(root, mainRoot, options.env ?? process.env.GOAL_LOOP_HYGIENE_SCRIPT)
    const touched = touchedPaths(root)
    if (touched.length === 0) return "hygiene: skipped — no touched files"
    if (!existsSync(script)) return `hygiene: skipped — no hygiene script at ${script}`
    const outcome = runCommand(root, ["bash", script, "--", ...touched])
    if (outcome.ok) return `hygiene: ok — ${touched.length} touched path(s) clean (error class)`
    failed = true
    return `hygiene: FAILED — error-class findings in touched paths (${outcome.tail})`
  })

  step("runtime", () => {
    const runtimeRoot = join(mainRoot, ".goal-loop")
    const stale = planRuntimePrune(runtimeRoot, nowMs)
    if (stale.length === 0) return "runtime: ok — nothing past 30 days"
    if (!apply) return `runtime: pending — ${stale.length} stale file(s) past 30 days would be removed`
    for (const path of stale) rmSync(path, { force: true })
    return `runtime: fixed — removed ${stale.length} stale file(s) past 30 days`
  })

  return { lines, failed }
}

// --- CLI ---

export interface SelfCleanupArgs {
  readonly apply: boolean
  readonly only: readonly SelfCleanupStep[]
}

export function parseSelfcleanupArgs(argv: readonly string[]): SelfCleanupArgs {
  let apply = false
  let only: SelfCleanupStep[] = [...SELF_CLEANUP_STEPS]
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === "--apply") {
      apply = true
    } else if (arg === "--only" && index + 1 < argv.length) {
      const wanted = argv[index + 1]!.split(",").filter((name) => name.length > 0)
      const invalid = wanted.filter((name) => !(SELF_CLEANUP_STEPS as readonly string[]).includes(name))
      if (invalid.length > 0 || wanted.length === 0) throw new Error(`unknown step(s): ${invalid.join(",") || "(none)"}`)
      only = wanted as SelfCleanupStep[]
      index++
    } else {
      throw new Error(`unknown argument "${arg}"`)
    }
  }
  return { apply, only }
}

const USAGE = "usage: bun script/gate/selfcleanup.ts [--apply] [--only ledger,backlog,docs,compile,hygiene,runtime]"

function main(): void {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(USAGE)
    return
  }
  let args: SelfCleanupArgs
  try {
    args = parseSelfcleanupArgs(argv)
  } catch (error) {
    console.error(`${USAGE} (${error instanceof Error ? error.message : String(error)})`)
    process.exit(2)
  }
  const root = join(import.meta.dir, "..", "..")
  const repository = findRepository(root)
  const mainRoot = repository ? coordinatorRoot(repository) : root
  const report = runSelfcleanup({ root, mainRoot, apply: args.apply, only: args.only })
  for (const line of report.lines) console.log(`selfcleanup ${line}`)
  process.exit(report.failed ? 1 : 0)
}

if (import.meta.main) main()

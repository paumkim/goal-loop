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
 * - feedback: drain the cross-repo feedback inbox
 *             (`${XDG_STATE_HOME:-~/.local/state}/goal-loop/feedback.jsonl`) that
 *             `goal-loop feedback` appends to from ANY project, filing each entry
 *             into this repo's backlog with provenance. The consumed file is
 *             deleted only after every entry was filed; unusable lines are parked
 *             in feedback.jsonl.skipped. This is the "scheduled job" of the
 *             agent feedback channel: no server, no checkout dependency for the
 *             reporter.
 * - docs:     `docs-watch.ts once` (stamps + changelog) instead of remembering it
 *             after a docs commit; dry-run reports via the read-only `check`.
 * - compile:  rebuild dist/tui.js, but only when TUI sources actually changed.
 * - hygiene:  the clean-code hygiene script (error class only) over touched paths —
 *             previously memory-only before every submit.
 * - runtime:  remove diagnostics artifacts and handoff notes older than 30 days from
 *             the main checkout's .goal-loop. learnings.jsonl is never pruned here:
 *             its terminal lines are load-bearing for the store's prune-IDs rule.
 * - git:      pack loose git objects in the main checkout once they pile up. Every
 *             commit (especially from worktrees) writes loose objects, but only a
 *             porcelain command in the main checkout triggers git's own auto-gc, so
 *             a coordinator repo grows loose forever: measured here at 24,848 loose
 *             objects / 396.7 MiB against 13.9 MiB packed. Repacking keeps every
 *             object (reachable in the main pack, unreachable in a cruft pack) and
 *             deletes only loose copies already in a pack. It never expires a reflog
 *             or prunes an object: deleting unreachable bytes stays a human decision.
 * - tmp:      remove stale test scratch dirs from the OS temp dir past 24 hours.
 *             Tests remove their own scratch dirs at file end, but a killed test
 *             process (timeout, SIGKILL) cannot, and each full run leaked ~1k
 *             dirs before the per-file cleanup landed. Only this repo's
 *             mkdtemp name families, directories, never symlinks.
 * - opencode-tmp: remove direct regular files in /tmp/opencode strictly older
 *             than 12 hours after a bounded lsof open-file check. Open files,
 *             symlinks, directories, other-user files, and unknown checks stay.
 *
 * Deliberately NOT automated (unsafe to guess): releasing stale claimed leases (a
 * live-but-quiet session looks identical), deleting preserved-work refs or scratch
 * branches not contained in dev, pruning unreachable git objects (the git step packs
 * them into a cruft pack and never deletes them), cache clearing
 * (script/diag/clear-caches.ts stays dry-run-first by design), and any release push/tag.
 *
 * Exit: 0 when every selected step is ok/pending/fixed/skipped, 1 when a step failed
 * (spawn error, malformed backlog ledger, hygiene errors), 2 on bad usage. One step's
 * failure never stops the others; every step reports its own line.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, lstatSync, readFileSync, realpathSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { coordinatorRoot, findRepository } from "../../src/core/coordinator/git.ts"
import { pathPresence } from "../../src/core/foundation/presence.ts"
import { workspaceContainmentError } from "../../src/core/foundation/workspace-containment.ts"
import { addItem, harvest, ledgerPath } from "../diag/backlog-harvest.ts"
import { feedbackInboxPath, feedbackItemOf, parkSkippedFeedback, readFeedbackInbox, takeFeedbackInbox } from "../diag/feedback-inbox.ts"
import { OPENCODE_TMP_PRUNE_MAX_AGE_MS, runOpencodeTmpPrune } from "./opencode-tmp-prune.ts"
import type { OpencodeTmpOpenFiles } from "./opencode-tmp-prune.ts"

/** Tail window the ledger readers bound themselves to; compaction keeps exactly this window. */
export const LEDGER_TAIL_MAX_BYTES = 256 * 1024
/** The archive is history-only (no reader), so its oldest bytes are droppable past this cap. */
export const ADVANCEMENT_ARCHIVE_MAX_BYTES = 1024 * 1024
/** Diagnostics artifacts and handoff notes are regenerable/leads-only; 30 days is past any live use. */
export const RUNTIME_PRUNE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** Test scratch dirs live only for their test process; a day past last touch is past any live use. */
export const TMP_PRUNE_MAX_AGE_MS = 24 * 60 * 60 * 1000
/**
 * Loose objects tolerated before the git step repacks. A cap, not a target: below it
 * the repack cost is not worth the few files, above it a coordinator repo that never
 * runs porcelain git commands would otherwise grow loose objects without bound.
 */
export const LOOSE_OBJECTS_MAX = 1000
/**
 * mkdtemp name families this repo's tests create in the OS temp dir. Backstop
 * only (tests remove their own scratch dirs at file end): a killed test
 * process cannot. Families stay narrow and distinctive so a shared /tmp
 * keeps other projects' dirs untouched.
 */
export const TMP_SCRATCH_FAMILIES = ["goal", "goalv2", "loop", "adv", "coordinator"] as const
/** A family name carrying an mkdtemp suffix: `<family>-<name>-<6 alphanumerics>`. */
const TMP_SCRATCH_NAME = new RegExp(`^(?:${TMP_SCRATCH_FAMILIES.join("|")})-.+-[A-Za-z0-9]{6}$`)

export const SELF_CLEANUP_STEPS = ["ledger", "backlog", "feedback", "docs", "compile", "hygiene", "runtime", "git", "opencode-tmp", "tmp"] as const
export type SelfCleanupStep = (typeof SELF_CLEANUP_STEPS)[number]

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

// --- advancement-ledger compaction (pure planning, fs in compactLedger) ---

/**
 * Char index where the aligned tail window starts — the same alignment readLedgerWindow applies.
 * The preceding byte distinguishes an exact record start from a partial first line; both compact
 * JSONL and pretty-printed records are supported. Undefined when no record boundary remains.
 */
export function alignedTailStart(text: string, maxBytes: number): number | undefined {
  const bytes = Buffer.from(text, "utf8")
  const totalBytes = bytes.length
  if (totalBytes <= maxBytes) return 0
  const windowStart = totalBytes - maxBytes
  const window = bytes.subarray(windowStart).toString("utf8")
  const startsAtRecord = bytes.toString("utf8", windowStart - 1, windowStart + 1) === "\n{"
  let lines: string[]
  if (startsAtRecord) {
    lines = window.split("\n")
  } else {
    const firstNewline = window.indexOf("\n")
    if (firstNewline === -1) return undefined
    lines = window.slice(firstNewline + 1).split("\n")
  }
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

// --- OS-temp scratch prune (stale test dirs a killed test process left behind) ---

/**
 * Stale scratch dirs in the OS temp dir: this repo's mkdtemp families only,
 * directories only (lstat, never symlinks), owned by this user, untouched past
 * the retention age.
 */
export function planTmpPrune(tmpRoot: string, nowMs: number, maxAgeMs: number = TMP_PRUNE_MAX_AGE_MS): string[] {
  const cutoff = nowMs - maxAgeMs
  let names: string[]
  try {
    names = readdirSync(tmpRoot)
  } catch (error) {
    if (provesAbsence(error)) return []
    throw error
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined
  const stale: string[] = []
  for (const name of names) {
    if (!TMP_SCRATCH_NAME.test(name)) continue
    const path = join(tmpRoot, name)
    try {
      const stat = lstatSync(path)
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue
      if (uid !== undefined && stat.uid !== uid) continue
      if (stat.mtimeMs < cutoff) stale.push(path)
    } catch (error) {
      if (!provesAbsence(error)) throw error
    }
  }
  return stale.sort()
}

// --- loose git objects (a coordinator repo writes objects but never runs auto-gc) ---

/** `git count-objects -v` readings: loose objects, their KiB, packed objects, their KiB, pack count. */
export interface ObjectCounts {
  readonly loose: number
  readonly looseKiB: number
  readonly packed: number
  readonly packedKiB: number
  readonly packs: number
}

/**
 * Parse `git count-objects -v`. Every field the step reports or plans on must be
 * present and numeric: a silently-defaulted 0 would read as "nothing to pack" and
 * skip the step forever, so a malformed reading throws instead.
 */
export function parseObjectCounts(stdout: string): ObjectCounts {
  const values = new Map<string, number>()
  for (const line of stdout.split("\n")) {
    const match = /^([a-z][a-z-]*): (\d+)$/.exec(line.trim())
    if (match) values.set(match[1]!, Number(match[2]))
  }
  const read = (key: string): number => {
    const value = values.get(key)
    if (value === undefined) throw new Error(`git count-objects output is missing "${key}"`)
    return value
  }
  return { loose: read("count"), looseKiB: read("size"), packed: read("in-pack"), packedKiB: read("size-pack"), packs: read("packs") }
}

/** Whether the loose set is past the repack threshold. */
export function needsObjectPacking(counts: ObjectCounts, max: number = LOOSE_OBJECTS_MAX): boolean {
  return counts.loose > max
}

/** Human size for one count-objects field (its unit is KiB). */
export const objectMiB = (kiB: number): string => `${(kiB / 1024).toFixed(1)} MiB`

/**
 * Read the object counts for `root`, or undefined when there is nothing this step can act
 * on: no repository, or no git binary. Any other git failure throws so the step reports it.
 */
function objectCounts(root: string): ObjectCounts | undefined {
  const result = spawnSync("git", ["count-objects", "-v"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  if (result.error) return undefined
  const stderr = typeof result.stderr === "string" ? result.stderr : ""
  if (result.status !== 0) {
    if (stderr.includes("not a git repository")) return undefined
    throw new Error(`git count-objects failed: ${stderr.trim() || `exit ${String(result.status)}`}`)
  }
  return parseObjectCounts(typeof result.stdout === "string" ? result.stdout : "")
}

/**
 * Pack every object and drop the loose copies now in a pack. `--cruft` puts unreachable
 * objects in a cruft pack instead of leaving them loose, so the loose count returns to 0
 * and the step does not re-fire forever; older git falls back to a plain repack, which
 * keeps unreachable objects loose. Neither form expires a reflog or prunes an object.
 */
function packLooseObjects(root: string): { readonly ok: boolean; readonly tail: string; readonly cruft: boolean } {
  const cruft = runCommand(root, ["git", "repack", "-q", "-d", "--cruft"])
  if (cruft.ok) return { ...cruft, cruft: true }
  const plain = runCommand(root, ["git", "repack", "-q", "-d"])
  return { ...plain, cruft: false }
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
    } catch (error) {
      if (!provesAbsence(error)) throw error
      return false
    }
  })
}

type HygieneConfig = {
  cleancode?: { skill?: unknown; hygieneScript?: unknown }
}

/**
 * Hygiene script resolution: env override, then the coordinator cleancode config
 * (`cleancode.skill` + `cleancode.hygieneScript`, the same contract the checklist
 * resolves), then the shipped default. Paths must stay repo-relative; an existing
 * script is returned canonically so a symlink cannot redirect execution outside root.
 */
export function hygieneScriptOf(root: string, mainRoot: string, env: string | undefined): string {
  const requireRelative = (path: string, label: string): string => {
    if (isAbsolute(path) || path.split("/").includes("..")) {
      throw new Error(`${label} must be repo-relative and contain no .. traversal`)
    }
    return path
  }
  const contained = (path: string): string => {
    let canonicalPath: string
    try {
      canonicalPath = realpathSync(path)
    } catch (error) {
      if (!provesAbsence(error)) throw error
      const containmentError = workspaceContainmentError(root, [path])
      if (containmentError !== undefined) {
        throw new Error(`clean-code hygiene script ${path} is not contained in the repository (${containmentError})`)
      }
      return path
    }
    const containmentError = workspaceContainmentError(root, [path])
    if (containmentError !== undefined) {
      throw new Error(`clean-code hygiene script ${path} is not contained in the repository (${containmentError})`)
    }
    return canonicalPath
  }
  if (env) return contained(join(root, requireRelative(env, "GOAL_LOOP_HYGIENE_SCRIPT")))

  let config: HygieneConfig | null = null
  try {
    config = JSON.parse(readFileSync(join(mainRoot, ".goal-loop", "coordinator", "config.json"), "utf8")) as HygieneConfig | null
  } catch (error) {
    // Absent or unparseable config falls back to the shipped default below; a coded
    // presence-unknown error (ELOOP/EACCES/...) fails loudly instead of silently
    // running the wrong script or skipping hygiene.
    const code = (error as { code?: unknown } | null)?.code
    if (typeof code === "string" && !provesAbsence(error)) throw error
  }
  const configuredSkill = config?.cleancode?.skill
  const skill = requireRelative(
    typeof configuredSkill === "string" && configuredSkill.length > 0 ? configuredSkill : "clean-code-habits",
    "cleancode.skill and cleancode.hygieneScript",
  )
  const skillRoot = join(root, ".agents", "skills", skill)
  const configured = config?.cleancode?.hygieneScript
  if (typeof configured === "string" && configured.length > 0) {
    return contained(join(skillRoot, requireRelative(configured, "cleancode.skill and cleancode.hygieneScript")))
  }
  return contained(join(skillRoot, "scripts", "code-hygiene.sh"))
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
  /** OS temp dir the tmp step scans; defaults to the real tmpdir() (tests inject a temp root). */
  readonly tmpRoot?: string
  /** OpenCode direct-file root and open-file probe; defaults are in opencode-tmp-prune.ts. */
  readonly opencodeTmpRoot?: string
  readonly opencodeTmpOpenFilePaths?: OpencodeTmpOpenFiles
  /** Feedback inbox the feedback step drains; defaults to feedbackInboxPath(env). */
  readonly feedbackInbox?: string
  /** Environment the inbox path resolves from; defaults to process.env. */
  readonly feedbackEnv?: Readonly<Record<string, string | undefined>>
  /** Loose-object threshold the git step repacks above; defaults to LOOSE_OBJECTS_MAX. */
  readonly looseObjectsMax?: number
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
    try {
      statSync(script)
    } catch (error) {
      if (!provesAbsence(error)) throw error
      return `hygiene: skipped — no hygiene script at ${script}`
    }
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

  step("git", () => {
    const max = options.looseObjectsMax ?? LOOSE_OBJECTS_MAX
    const before = objectCounts(mainRoot)
    if (before === undefined) return "git: skipped — not a git repository"
    const summary = `${before.loose} loose object(s) (${objectMiB(before.looseKiB)}), ${before.packed} packed (${objectMiB(before.packedKiB)})`
    if (!needsObjectPacking(before, max)) return `git: ok — ${summary}`
    if (!apply) return `git: pending — ${summary}; repacking would fold the loose objects into the packs`
    const packed = packLooseObjects(mainRoot)
    if (!packed.ok) {
      failed = true
      return `git: FAILED — repack failed (${packed.tail})`
    }
    const after = objectCounts(mainRoot)
    if (after === undefined) {
      failed = true
      return "git: FAILED — object counts unreadable after repack"
    }
    const folded = before.loose - after.loose
    if (folded <= 0) return `git: ok — nothing packable; ${after.loose} loose object(s) (${objectMiB(after.looseKiB)}) are unreachable and kept`
    const cruft = packed.cruft ? "" : " (git predates --cruft; unreachable objects stay loose)"
    return `git: fixed — packed ${folded} loose object(s) (${objectMiB(before.looseKiB)} → ${objectMiB(after.looseKiB)} loose, ${after.packs} pack(s))${cruft}`
  })

  step("feedback", () => {
    // Cross-repo feedback: sessions in other projects append to one per-machine inbox;
    // this step drains it into the goal-loop repo's backlog. Writes the MAIN checkout's
    // ledger (the inbox is machine-global), and only after every entry was filed: a crash
    // mid-drain leaves the consumed file, which the next run files first (the upsert by id
    // is idempotent) instead of renaming a new inbox over it.
    const inbox = options.feedbackInbox ?? feedbackInboxPath(options.feedbackEnv ?? process.env)
    if (!apply) {
      const pending = [inbox, `${inbox}.consumed`]
        .filter((path) => pathPresence(path) !== "absent")
        .map(readFeedbackInbox)
      const entries = pending.reduce((count, read) => count + read.entries.length, 0)
      const skipped = pending.reduce((count, read) => count + read.skipped.length, 0)
      if (entries === 0 && skipped === 0) return "feedback: ok — inbox empty"
      const skippedNote = skipped === 0 ? "" : `, ${skipped} unusable line(s)`
      return `feedback: pending — ${entries} entr${entries === 1 ? "y" : "ies"} would be filed into the backlog${skippedNote}`
    }
    const path = ledgerPath(mainRoot)
    let filed = 0
    let parked = 0
    // At most two sources: a crashed drain's consumed file, then the inbox itself.
    for (let round = 0; round < 2; round++) {
      const taken = takeFeedbackInbox(inbox)
      if (taken === undefined) break
      for (const entry of taken.read.entries) addItem(path, feedbackItemOf(entry))
      parkSkippedFeedback(taken.read, inbox)
      rmSync(taken.consumed, { force: true })
      filed += taken.read.entries.length
      parked += taken.read.skipped.length
    }
    if (filed === 0 && parked === 0) return "feedback: ok — inbox empty"
    const skipped = parked === 0 ? "" : `, parked ${parked} unusable line(s) in ${inbox}.skipped`
    return `feedback: fixed — filed ${filed} entr${filed === 1 ? "y" : "ies"} into ${path}${skipped}`
  })

  step("opencode-tmp", () => {
    const outcome = runOpencodeTmpPrune({
      root: options.opencodeTmpRoot,
      nowMs,
      apply,
      openFilePaths: options.opencodeTmpOpenFilePaths,
    })
    const age = `${OPENCODE_TMP_PRUNE_MAX_AGE_MS / 3600000} hours`
    if (outcome.status === "skipped") return `opencode-tmp: skipped — ${outcome.reason}`
    if (outcome.status === "ok") return `opencode-tmp: ok — ${outcome.reason}`
    if (outcome.status === "pending") return `opencode-tmp: pending — ${outcome.files.length} stale direct file(s) past ${age} would be removed`
    return `opencode-tmp: fixed — removed ${outcome.files.length} stale direct file(s) past ${age}`
  })

  step("tmp", () => {
    const stale = planTmpPrune(options.tmpRoot ?? tmpdir(), nowMs)
    const age = `${TMP_PRUNE_MAX_AGE_MS / 3600000} hours`
    if (stale.length === 0) return `tmp: ok — no stale scratch dirs past ${age}`
    if (!apply) return `tmp: pending — ${stale.length} stale scratch dir(s) past ${age} would be removed`
    for (const path of stale) rmSync(path, { recursive: true, force: true })
    return `tmp: fixed — removed ${stale.length} stale scratch dir(s) past ${age}`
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
  let onlySeen = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === "--apply") {
      if (apply) throw new Error("duplicate --apply")
      apply = true
    } else if (arg === "--only" && index + 1 < argv.length) {
      if (onlySeen) throw new Error("duplicate --only")
      onlySeen = true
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

const USAGE = "usage: bun script/gate/selfcleanup.ts [--apply] [--only ledger,backlog,feedback,docs,compile,hygiene,runtime,git,opencode-tmp,tmp]"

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

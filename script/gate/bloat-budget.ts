#!/usr/bin/env bun
/**
 * bloat-budget: hard caps on repo growth, checked like any other gate.
 *
 * A cap is a ceiling, not a target. Headroom is deliberate so ordinary leases do not thrash
 * on merge; hitting one is the signal to spend a lease on cleanup instead of raising it.
 * Raising a cap is a normal reviewed diff, which is exactly where bloat should become
 * visible.
 *
 * Metrics read the tracked tree only, so the number is identical in a worktree, a merge
 * scratch tree and CI.
 *
 * `markdownLines` counts live Markdown only. The verbatim workstream history under
 * `specs/archive/` is append-only archive, pinned by the SPEC role-split gate and grown by
 * rotation, not agent context; counting it made the budget false-alarm on every rotation.
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const CAPS_FILE = join(import.meta.dir, "bloat-budget.json")

export const METRICS = ["trackedFiles", "testFiles", "markdownLines", "sourceLines", "changelogBytes"] as const
export type Metric = (typeof METRICS)[number]
/** Verbatim history archives: append-only, pinned elsewhere, never loaded as live context. */
export const HISTORY_ARCHIVE_PREFIXES = ["specs/archive/"] as const
/** True for a Markdown file that counts against the live-markdown budget. */
export const isLiveMarkdown = (path: string): boolean =>
  path.endsWith(".md") && !HISTORY_ARCHIVE_PREFIXES.some((prefix) => path.startsWith(prefix))
export type Caps = Record<Metric, number>

export interface Overage {
  readonly metric: Metric
  readonly value: number
  readonly cap: number
  readonly over: number
}

const git = (root: string, args: readonly string[]): string =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })

const lineCount = (text: string): number => {
  if (text.length === 0) return 0
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
}

/**
 * Parse the caps file. A missing, non-numeric, negative or non-finite cap would make every
 * `measured > cap` comparison false and silently unenforce that metric, so an invalid shape
 * fails loudly instead of passing the gate.
 */
export function parseCaps(text: string): Caps {
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("bloat-budget caps have invalid shape: expected a JSON object")
  }
  const record = parsed as Record<string, unknown>
  const caps = {} as Record<Metric, number>
  for (const metric of METRICS) {
    const value = record[metric]
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`bloat-budget caps have invalid shape: "${metric}" must be a non-negative finite number`)
    }
    caps[metric] = value
  }
  return caps
}

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}
/** EISDIR proves a directory sits where a file belongs; presence is known, the type is wrong. */
const isDirectoryPath = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "EISDIR"

export const measure = (root: string): Caps => {
  // Outside a git checkout the listing dies with a raw fatal + stack; name the failed
  // step instead (main renders it as the FAIL line). Coded reads below still throw raw.
  let listing: string
  try {
    listing = git(root, ["ls-files", "-z"])
  } catch {
    throw new Error("git ls-files failed")
  }
  const files = listing.split("\0").filter((file) => file.length > 0)
  // A tracked-but-deleted file (still in the index, gone from the worktree) proves
  // absence and counts as zero lines; a presence-unknown read (looped symlink,
  // permission) still fails the gate instead of silently counting as zero.
  const read = (path: string): string => {
    try {
      return readFileSync(join(root, path), "utf8")
    } catch (error) {
      if (provesAbsence(error)) return ""
      throw error
    }
  }
  const sumLines = (paths: readonly string[]): number =>
    paths.reduce((total, path) => total + lineCount(read(path)), 0)
  const changelog = join(root, "docs/changelog.html")
  // Only a proved-absent changelog counts as zero bytes; a presence-unknown one (looped
  // symlink, permission) must fail the gate instead of an `existsSync` false reading as 0.
  const changelogBytes = (): number => {
    try {
      return Buffer.byteLength(readFileSync(changelog))
    } catch (error) {
      if (provesAbsence(error)) return 0
      throw error
    }
  }
  return {
    trackedFiles: files.length,
    testFiles: files.filter((file) => /\.test\.tsx?$/.test(file)).length,
    markdownLines: sumLines(files.filter(isLiveMarkdown)),
    sourceLines: sumLines(files.filter((file) => file.startsWith("src/"))),
    changelogBytes: changelogBytes(),
  }
}

export const overages = (current: Caps, caps: Caps): Overage[] =>
  METRICS.flatMap((metric) => {
    const measured = current[metric]
    const cap = caps[metric]
    return measured > cap ? [{ metric, value: measured, cap, over: measured - cap }] : []
  })

const format = (current: Caps, caps: Caps): string =>
  [
    "bloat-budget (value / cap):",
    ...METRICS.map((metric) => {
      const measured = current[metric]
      const cap = caps[metric]
      return `  ${(measured > cap ? "OVER" : "ok").padEnd(4)} ${metric.padEnd(14)} ${String(measured).padStart(8)} / ${String(cap).padStart(8)}`
    }),
  ].join("\n")

function main(): void {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log("usage: bun script/gate/bloat-budget.ts [check|report]")
    return
  }
  const [command = "check"] = argv
  if (argv.length > 1 || (command !== "check" && command !== "report")) {
    console.error("usage: bun script/gate/bloat-budget.ts [check|report]")
    process.exit(2)
  }
  let capsText: string
  try {
    capsText = readFileSync(CAPS_FILE, "utf8")
  } catch (error) {
    // Absence or a directory at the caps path is named plainly, not folded into
    // "invalid shape" with a raw EISDIR/ENOENT code; anything else still throws.
    if (isDirectoryPath(error)) {
      console.error("bloat-budget: caps file is not a file; restore script/gate/bloat-budget.json and rerun")
      process.exit(1)
    }
    if (!provesAbsence(error)) throw error
    console.error("bloat-budget: caps file is missing; restore script/gate/bloat-budget.json and rerun")
    process.exit(1)
  }
  let caps: Caps
  try {
    caps = parseCaps(capsText)
  } catch (error) {
    console.error(`bloat-budget: caps file has invalid shape (${String(error)})`)
    process.exit(1)
  }
  let current: Caps
  try {
    current = measure(ROOT)
  } catch (error) {
    // A failed listing is the FAIL line below; a coded presence-unknown read
    // (ELOOP/EACCES) still throws, failing loudly instead of reading as a git failure.
    if (typeof (error as { code?: unknown } | null)?.code === "string") throw error
    console.error(`bloat-budget: ${error instanceof Error ? error.message : String(error)}; run inside a git checkout`)
    process.exit(1)
  }
  console.log(format(current, caps))
  if (command === "report") return
  const over = overages(current, caps)
  if (over.length === 0) {
    console.log("bloat-budget: ok (all metrics under cap)")
    return
  }
  console.error("bloat-budget: over cap:")
  for (const item of over) console.error(`  - ${item.metric}: ${item.value} > ${item.cap} (+${item.over})`)
  console.error("  spend a cleanup lease to shrink it, or raise the cap deliberately in script/gate/bloat-budget.json")
  process.exit(1)
}

if (import.meta.main) main()

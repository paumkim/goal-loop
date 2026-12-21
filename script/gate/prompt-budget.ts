#!/usr/bin/env bun
/**
 * prompt-budget: caps and anti-pattern checks for the prompt surfaces, where harness
 * bloat accumulates without showing up in the source-line budget.
 *
 * The surfaces are the instruction text an agent actually reads: the core prompts,
 * the harness instruction block, AGENTS.md, skills and the judge-flow retirement record.
 *
 * Three checks, all zero-dependency heuristics with stable definitions:
 *   lines       per surface group, capped in prompt-budget.json
 *   duplicates  the same normalized prose line in two or more surface files
 *   patterns    booster words and ritual/scaffold phrases the harness guidance
 *               advises against (IMPORTANT/MUST/CRITICAL, double-check, think
 *               step by step, review every, mandatory delegation, brainstorm tags)
 *
 * Caps are ceilings with headroom. Hitting one means delete or merge text, or raise
 * the cap deliberately in prompt-budget.json (a reviewed diff).
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const BUDGET_FILE = join(import.meta.dir, "prompt-budget.json")

export interface SurfaceGroup {
  readonly name: string
  readonly paths: readonly string[]
  readonly extensions: readonly string[]
  readonly lines: number
}

export interface Budget {
  readonly groups: readonly SurfaceGroup[]
  readonly maxDuplicateLines: number
}

export interface SurfaceFile {
  readonly path: string
  readonly group: string
  readonly text: string
}

export interface GroupMeasure {
  readonly name: string
  readonly lines: number
  readonly cap: number
}

export interface DuplicateLine {
  readonly line: string
  readonly paths: readonly string[]
}

export interface AntiPatternHit {
  readonly path: string
  readonly line: number
  readonly pattern: string
  readonly text: string
}

/** Upper-case boosters and ritual/scaffold phrases this harness avoids; lower-case prose is fine. */
export const ANTI_PATTERNS: ReadonlyArray<{ readonly name: string; readonly pattern: RegExp }> = [
  { name: "booster", pattern: /\b(?:IMPORTANT|MUST|CRITICAL|NEVER|ALWAYS)\b/ },
  { name: "verification-ritual", pattern: /\bdouble[- ]check\b/i },
  { name: "reasoning-scaffold", pattern: /\bthink (?:step[- ]by[- ]step|out loud)\b/i },
  { name: "review-every", pattern: /\breview every\b/i },
  { name: "mandatory-delegation", pattern: /\b(?:must|always) delegate\b/i },
  { name: "brainstorm-tag", pattern: /<brainstorm>/i },
]

const lineCount = (text: string): number => {
  if (text.length === 0) return 0
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
}

/** Lowercase, drop punctuation and markdown marks, collapse whitespace: the comparison key. */
export const normalizeLine = (line: string): string =>
  line
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const CODE_MARKERS = /=>|[={}]/
const CODE_START =
  /^\s*(?:if|for|while|switch|case|return|const|let|var|function|import|export|type|interface|class|else|try|catch|throw|new)\b/

/**
 * A prose line has six or more words and is not code. The filter is deliberately
 * conservative: a missed duplicate is cheaper than flagging shared type guards.
 */
export const isProseLine = (line: string): boolean => {
  if (CODE_MARKERS.test(line) || CODE_START.test(line)) return false
  return normalizeLine(line)
    .split(" ")
    .filter((word) => /[a-z]/.test(word)).length >= 6
}

export const parseBudget = (text: string): Budget => {
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error('expected a JSON object with "groups" and "maxDuplicateLines"')
  }
  const record = parsed as Record<string, unknown>
  if (!Array.isArray(record.groups) || record.groups.length === 0) {
    throw new Error('"groups" must be a non-empty array')
  }
  const groups = record.groups.map((item: unknown, index: number): SurfaceGroup => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`groups[${index}] must be an object`)
    }
    const group = item as Record<string, unknown>
    const label = `groups[${index}]`
    if (typeof group.name !== "string" || group.name.length === 0) {
      throw new Error(`${label}.name must be a non-empty string`)
    }
    if (!Array.isArray(group.paths) || group.paths.length === 0 || !group.paths.every((path) => typeof path === "string" && path.length > 0)) {
      throw new Error(`${label}.paths must be a non-empty array of strings`)
    }
    if (!Array.isArray(group.extensions) || !group.extensions.every((ext) => typeof ext === "string")) {
      throw new Error(`${label}.extensions must be an array of strings`)
    }
    if (typeof group.lines !== "number" || !Number.isFinite(group.lines) || group.lines < 0) {
      throw new Error(`${label}.lines must be a non-negative finite number`)
    }
    return {
      name: group.name,
      paths: group.paths as string[],
      extensions: group.extensions as string[],
      lines: group.lines,
    }
  })
  const maxDuplicateLines = record.maxDuplicateLines
  if (typeof maxDuplicateLines !== "number" || !Number.isInteger(maxDuplicateLines) || maxDuplicateLines < 0) {
    throw new Error('"maxDuplicateLines" must be a non-negative integer')
  }
  return { groups, maxDuplicateLines }
}

const walk = (dir: string, extensions: readonly string[], out: string[]): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, extensions, out)
    else if (entry.isFile() && (extensions.length === 0 || extensions.some((ext) => entry.name.endsWith(ext)))) out.push(path)
  }
  return out
}

/** Read every surface file. A listed path that no longer exists throws instead of unenforcing its group. */
export const collectFiles = (root: string, groups: readonly SurfaceGroup[]): SurfaceFile[] => {
  const files = new Map<string, SurfaceFile>()
  for (const group of groups) {
    for (const target of group.paths) {
      const path = join(root, target)
      const stat = statSync(path)
      const found = stat.isDirectory()
        ? walk(path, group.extensions, []).sort()
        : stat.isFile()
          ? [path]
          : []
      for (const file of found) {
        const relative = file.slice(root.length + 1).split("\\").join("/")
        if (!files.has(relative)) files.set(relative, { path: relative, group: group.name, text: readFileSync(file, "utf8") })
      }
    }
  }
  // Code-unit order, not localeCompare: ICU collation is locale-dependent (case ranks
  // differently per locale), so the same report could order differently on different machines.
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export const groupMeasures = (files: readonly SurfaceFile[], groups: readonly SurfaceGroup[]): GroupMeasure[] =>
  groups.map((group) => ({
    name: group.name,
    cap: group.lines,
    lines: files.filter((file) => file.group === group.name).reduce((total, file) => total + lineCount(file.text), 0),
  }))

/** Prose lines repeated across different surface files; repetition inside one file is not a cross-surface duplicate. */
export const duplicateLines = (files: readonly SurfaceFile[]): DuplicateLine[] => {
  const byLine = new Map<string, { text: string; paths: Set<string> }>()
  for (const file of files) {
    for (const line of file.text.split("\n")) {
      if (!isProseLine(line)) continue
      const key = normalizeLine(line)
      const entry = byLine.get(key) ?? { text: line.trim(), paths: new Set<string>() }
      entry.paths.add(file.path)
      byLine.set(key, entry)
    }
  }
  return [...byLine.values()]
    .filter((entry) => entry.paths.size > 1)
    .map((entry) => ({ line: entry.text, paths: [...entry.paths].sort() }))
    // Code-unit order, not localeCompare: see collectFiles.
    .sort((a, b) => (a.line < b.line ? -1 : a.line > b.line ? 1 : 0))
}

export const antiPatternHits = (files: readonly SurfaceFile[]): AntiPatternHit[] => {
  const hits: AntiPatternHit[] = []
  for (const file of files) {
    file.text.split("\n").forEach((text, index) => {
      for (const { name, pattern } of ANTI_PATTERNS) {
        if (pattern.test(text)) hits.push({ path: file.path, line: index + 1, pattern: name, text: text.trim() })
      }
    })
  }
  return hits
}

const printDetails = (duplicates: readonly DuplicateLine[], hits: readonly AntiPatternHit[]): void => {
  for (const duplicate of duplicates) console.log(`  duplicate ${duplicate.paths.join(" | ")}: ${duplicate.line}`)
  for (const hit of hits) console.log(`  pattern ${hit.path}:${hit.line} [${hit.pattern}] ${hit.text}`)
}

function main(): void {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log("usage: bun script/gate/prompt-budget.ts [check|report]")
    return
  }
  const [command = "check"] = argv
  if (argv.length > 1 || (command !== "check" && command !== "report")) {
    console.error("usage: bun script/gate/prompt-budget.ts [check|report]")
    process.exit(2)
  }
  let budget: Budget
  try {
    budget = parseBudget(readFileSync(BUDGET_FILE, "utf8"))
  } catch (error) {
    console.error(`prompt-budget: budget file missing or invalid (${String(error)})`)
    process.exit(1)
  }
  let files: SurfaceFile[]
  try {
    files = collectFiles(ROOT, budget.groups)
  } catch (error) {
    console.error(`prompt-budget: a configured surface is unreadable (${String(error)})`)
    process.exit(1)
  }
  const measures = groupMeasures(files, budget.groups)
  const duplicates = duplicateLines(files)
  const hits = antiPatternHits(files)
  console.log("prompt-budget (lines / cap):")
  for (const measure of measures) {
    const state = measure.lines > measure.cap ? "OVER" : "ok"
    console.log(`  ${state.padEnd(4)} ${measure.name.padEnd(22)} ${String(measure.lines).padStart(6)} / ${String(measure.cap).padStart(6)}`)
  }
  const duplicateState = duplicates.length > budget.maxDuplicateLines ? "OVER" : "ok"
  console.log(`  ${duplicateState.padEnd(4)} ${"cross-surface duplicates".padEnd(22)} ${String(duplicates.length).padStart(6)} / ${String(budget.maxDuplicateLines).padStart(6)}`)
  console.log(`  ${(hits.length > 0 ? "OVER" : "ok").padEnd(4)} ${"anti-pattern hits".padEnd(22)} ${String(hits.length).padStart(6)}`)
  if (command === "report") {
    printDetails(duplicates, hits)
    return
  }
  const over = measures.filter((measure) => measure.lines > measure.cap)
  if (over.length === 0 && duplicates.length <= budget.maxDuplicateLines && hits.length === 0) {
    console.log("prompt-budget: ok")
    return
  }
  for (const measure of over) console.error(`prompt-budget: ${measure.name}: ${measure.lines} lines > ${measure.cap}`)
  if (duplicates.length > budget.maxDuplicateLines) {
    console.error(`prompt-budget: cross-surface duplicates: ${duplicates.length} > ${budget.maxDuplicateLines}`)
    printDetails(duplicates, [])
  }
  if (hits.length > 0) {
    console.error("prompt-budget: harness anti-patterns:")
    printDetails([], hits)
  }
  process.exit(1)
}

if (import.meta.main) main()

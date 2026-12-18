#!/usr/bin/env bun
/**
 * codequality: zero-dependency complexity gate for `src/`, in the spirit of
 * `baml codequality`: tests, cognitive/cyclomatic complexity, nesting, path
 * estimates, exits and function count — as one small table.
 *
 * Function bodies are found by a line/regex scan over comment- and string-free
 * code (no parser dependency, nothing to install). Metrics are heuristics with
 * stable definitions so a regression in any of them fails `check`:
 *   cyclomatic  1 + decisions (if/for/while/case/catch/ternary/&&/||)
 *   cognitive   decisions weighted by nesting depth, +1 per else, +1 per
 *               boolean-operator run change
 *   npath       estimated paths: decisions² + exits×decisions + 1 (stable proxy scale)
 *   exits       return / throw / break / continue statements
 * Caps are ceilings with headroom. Hitting one means simplify or split a
 * function; raising a cap is a deliberate, reviewed diff (see `report`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

export interface FunctionMetrics {
  readonly path: string
  readonly name: string
  readonly line: number
  readonly cyclomatic: number
  readonly cognitive: number
  readonly maxNesting: number
  readonly npath: number
  readonly exits: number
}

export interface CodeQualityTotals {
  readonly functions: number
  readonly worstCognitive: number
  readonly worstCognitiveAt: string
  readonly totalCognitive: number
  readonly worstCyclomatic: number
  readonly totalCyclomatic: number
  readonly maxNesting: number
  readonly worstNpath: number
  readonly worstExits: number
  readonly totalExits: number
}

export const METRIC_KEYS = [
  "functions",
  "worstCognitive",
  "totalCognitive",
  "worstCyclomatic",
  "totalCyclomatic",
  "maxNesting",
  "worstNpath",
  "worstExits",
  "totalExits",
] as const
export type MetricKey = (typeof METRIC_KEYS)[number]
export type Caps = Record<MetricKey, number>

/** Ceilings with headroom over the tree at introduction; raise deliberately, never to fit growth. */
export const CAPS: Caps = {
  functions: 1303,
  worstCognitive: 142,
  totalCognitive: 5291,
  worstCyclomatic: 58,
  totalCyclomatic: 5202,
  maxNesting: 6,
  worstNpath: 3350,
  worstExits: 28,
  totalExits: 2078,
}

const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "with", "else", "return", "function"])

/** Keywords after which an operand (so possibly a regex) may follow; any other word ends an operand. */
const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await", "throw",
])

/** Blank comments and strings/regex literals so braces and keywords inside them never count. */
export const stripNoise = (code: string): string => {
  let out = ""
  let last = ""
  // The word ending the previous token (kept across whitespace only), so a regex after
  // `return`/`case`/`typeof` is not read as division. A word after `.` is a property name.
  let word = ""
  let lastWord = ""
  let wordIsProperty = false
  let index = 0
  const flushWord = (): void => {
    lastWord = wordIsProperty ? "" : word
    word = ""
    wordIsProperty = false
  }
  const blank = (text: string): void => {
    out += text.replace(/[^\n]/g, " ")
    last = "x"
    flushWord()
    lastWord = ""
  }
  while (index < code.length) {
    const ch = code[index] ?? ""
    const next = code[index + 1] ?? ""
    if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", index)
      const stop = end === -1 ? code.length : end
      blank(code.slice(index, stop))
      index = stop
      continue
    }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", index + 2)
      const stop = end === -1 ? code.length : end + 2
      blank(code.slice(index, stop))
      index = stop
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let cursor = index + 1
      while (cursor < code.length) {
        const inner = code[cursor] ?? ""
        if (inner === "\\") cursor += 2
        else if (inner === ch) {
          cursor += 1
          break
        } else cursor += 1
      }
      blank(code.slice(index, cursor))
      index = cursor
      continue
    }
    if (ch === "/" && (last === "" || "(,=:[!&|?{};%+-*~^<>/".includes(last) || REGEX_PREFIX_KEYWORDS.has(lastWord))) {
      let cursor = index + 1
      let inClass = false
      while (cursor < code.length) {
        const inner = code[cursor] ?? ""
        if (inner === "\\") cursor += 2
        else if (inner === "[") {
          inClass = true
          cursor += 1
        } else if (inner === "]") {
          inClass = false
          cursor += 1
        } else if (inner === "/" && !inClass) {
          cursor += 1
          break
        } else cursor += 1
      }
      while (/[a-z]/.test(code[cursor] ?? "")) cursor += 1
      blank(code.slice(index, cursor))
      index = cursor
      continue
    }
    out += ch
    if (/\s/.test(ch)) {
      flushWord()
    } else if (/[A-Za-z_$]/.test(ch)) {
      if (word === "" && last === ".") wordIsProperty = true
      word += ch
      last = ch
    } else {
      flushWord()
      last = ch
    }
    index += 1
  }
  return out
}

interface Span {
  readonly name: string
  readonly start: number
  readonly end: number
}

const matchingBrace = (code: string, open: number): number => {
  let depth = 0
  for (let index = open; index < code.length; index += 1) {
    const ch = code[index]
    if (ch === "{") depth += 1
    else if (ch === "}") {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return code.length
}

const FUNCTION_RE = /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*(?::[^{;]*)?\{/g
const ARROW_RE = /(?:\b([A-Za-z_$][\w$]*)\s*=)?\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^{=;]*)?\s*=>\s*\{/g
const METHOD_RE = /(?:^|\n)[ \t]*(?:(?:public|private|protected|static|async|get|set|readonly|abstract)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{;]*)?\{/g

/** Brace-bodied functions, nested ones included; each decision is attributed to its innermost function. */
export const findFunctions = (code: string): Span[] => {
  const found = new Map<number, string>()
  const offer = (name: string | undefined, match: RegExpMatchArray): void => {
    if (name && KEYWORDS.has(name)) return
    // Every signature regex ends at the body's opening brace. Take that one: the first `{`
    // after the signature start can be a default parameter object or a generic argument.
    const brace = (match.index ?? 0) + match[0].length - 1
    if (!found.has(brace)) found.set(brace, name ?? "anonymous")
  }
  for (const match of code.matchAll(FUNCTION_RE)) offer(match[1], match)
  for (const match of code.matchAll(ARROW_RE)) offer(match[1], match)
  for (const match of code.matchAll(METHOD_RE)) offer(match[1], match)
  return [...found.keys()]
    .sort((a, b) => a - b)
    .map((start) => ({ name: found.get(start) ?? "anonymous", start, end: matchingBrace(code, start) }))
}

const maskNested = (code: string, span: Span, all: readonly Span[]): string => {
  const chars = [...code.slice(span.start, span.end + 1)]
  for (const inner of all) {
    if (inner === span || inner.start <= span.start || inner.end >= span.end) continue
    for (let index = inner.start - span.start; index <= inner.end - span.start; index += 1) {
      if (chars[index] && chars[index] !== "\n") chars[index] = " "
    }
  }
  return chars.join("")
}

const TOKEN_RE = /\b(if|for|while|do|switch|case|catch|else|return|throw|break|continue)\b|&&|\|\||\?\?|\?\.|\?|[{}();]/g

const metricsOf = (body: string): Omit<FunctionMetrics, "path" | "name" | "line"> => {
  let cyclomatic = 1
  let cognitive = 0
  let maxNesting = 0
  let exits = 0
  let decisions = 0
  let depth = 0
  let lastBool = ""
  for (const match of body.matchAll(TOKEN_RE)) {
    const token = match[0]
    const penalty = Math.max(0, depth - 1)
    if (token === "{") {
      depth += 1
      maxNesting = Math.max(maxNesting, depth - 1)
    } else if (token === "}") {
      depth = Math.max(0, depth - 1)
    } else if (token === ";") {
      lastBool = ""
    } else if (token === "if" || token === "for" || token === "while" || token === "do" || token === "catch") {
      cyclomatic += 1
      cognitive += 1 + penalty
      decisions += 1
      lastBool = ""
    } else if (token === "switch") {
      cognitive += 1 + penalty
      lastBool = ""
    } else if (token === "case") {
      cyclomatic += 1
      cognitive += 1
      decisions += 1
    } else if (token === "else") {
      cognitive += 1
    } else if (token === "return" || token === "throw" || token === "break" || token === "continue") {
      exits += 1
    } else if (token === "&&" || token === "||") {
      cyclomatic += 1
      if (lastBool !== token) cognitive += 1
      lastBool = token
    } else if (token === "?") {
      cyclomatic += 1
      cognitive += 1 + penalty
      decisions += 1
    }
  }
  return { cyclomatic, cognitive, maxNesting, exits, npath: decisions * decisions + exits * decisions + 1 }
}

export const analyzeSource = (path: string, code: string): FunctionMetrics[] => {
  const stripped = stripNoise(code)
  const spans = findFunctions(stripped)
  return spans.map((span) => ({
    path,
    name: span.name,
    line: stripped.slice(0, span.start).split("\n").length,
    ...metricsOf(maskNested(stripped, span, spans)),
  }))
}

const sourceFiles = (root: string): string[] => {
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.tsx?$/.test(name)) found.push(relative(root, full))
    }
  }
  walk(join(root, "src"))
  return found.sort()
}

export const summarize = (all: readonly FunctionMetrics[]): CodeQualityTotals => {
  const worst = all.reduce<FunctionMetrics | null>((best, item) => (!best || item.cognitive > best.cognitive ? item : best), null)
  return {
    functions: all.length,
    worstCognitive: worst?.cognitive ?? 0,
    worstCognitiveAt: worst ? `${worst.path}:${worst.line} ${worst.name}` : "none",
    totalCognitive: all.reduce((sum, item) => sum + item.cognitive, 0),
    worstCyclomatic: all.reduce((max, item) => Math.max(max, item.cyclomatic), 0),
    totalCyclomatic: all.reduce((sum, item) => sum + item.cyclomatic, 0),
    maxNesting: all.reduce((max, item) => Math.max(max, item.maxNesting), 0),
    worstNpath: all.reduce((max, item) => Math.max(max, item.npath), 0),
    worstExits: all.reduce((max, item) => Math.max(max, item.exits), 0),
    totalExits: all.reduce((sum, item) => sum + item.exits, 0),
  }
}

export const analyzeRepo = (root: string): CodeQualityTotals =>
  summarize(sourceFiles(root).flatMap((path) => analyzeSource(path, readFileSync(join(root, path), "utf8"))))

export interface Overage {
  readonly metric: MetricKey
  readonly value: number
  readonly cap: number
}

export const overages = (totals: CodeQualityTotals, caps: Caps): Overage[] =>
  METRIC_KEYS.flatMap((metric) => {
    const measured = totals[metric]
    return measured > caps[metric] ? [{ metric, value: measured, cap: caps[metric] }] : []
  })

const format = (totals: CodeQualityTotals, caps: Caps): string => {
  const row = (label: string, key: MetricKey, extra = ""): string =>
    `  ${(totals[key] > caps[key] ? "OVER" : "ok").padEnd(4)} ${label.padEnd(18)} ${String(totals[key]).padStart(7)} / ${String(caps[key]).padStart(7)}${extra}`
  return [
    "codequality (value / cap):",
    row("functions", "functions"),
    row("worst cognitive", "worstCognitive", `  (${totals.worstCognitiveAt})`),
    row("total cognitive", "totalCognitive"),
    row("worst cyclomatic", "worstCyclomatic"),
    row("total cyclomatic", "totalCyclomatic"),
    row("max nesting", "maxNesting"),
    row("worst npath", "worstNpath"),
    row("worst exits", "worstExits"),
    row("total exits", "totalExits"),
  ].join("\n")
}

function main(): void {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log("usage: bun script/gate/codequality.ts [check|report]")
    return
  }
  const [command = "check"] = argv
  if (argv.length > 1 || (command !== "check" && command !== "report")) {
    console.error("usage: bun script/gate/codequality.ts [check|report]")
    process.exit(2)
  }
  // Probe src/ before the walk: an absent (or non-directory) tree is a FAIL line, not a raw
  // scandir ENOENT/ENOTDIR stack (and never a vacuous all-zero report). A looped src/ still throws, loudly.
  try {
    if (!statSync(join(ROOT, "src")).isDirectory()) {
      console.error("codequality: src/ is not a directory; restore src/ and rerun")
      process.exit(1)
    }
  } catch (error) {
    if (!provesAbsence(error)) throw error
    console.error("codequality: src/ is missing; restore src/ and rerun")
    process.exit(1)
  }
  const totals = analyzeRepo(ROOT)
  console.log(format(totals, CAPS))
  if (command === "report") return
  const over = overages(totals, CAPS)
  if (over.length === 0) {
    console.log("codequality: ok (all metrics under cap)")
    return
  }
  console.error("codequality: over cap:")
  for (const item of over) console.error(`  - ${item.metric}: ${item.value} > ${item.cap}`)
  console.error("  simplify or split the worst function, or raise the cap deliberately in script/gate/codequality.ts")
  process.exit(1)
}

if (import.meta.main) main()

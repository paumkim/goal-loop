/**
 * Line-oriented declaration extraction.
 *
 * No tree-sitter dependency: for a repo map we only need names and kinds, and a
 * per-line pattern is enough for top-level declarations. Bodies are never read
 * into the map; the packer sends whole files when the model needs them.
 */
import type { FileSymbol, LanguageId, SymbolKind } from "./types.ts"

interface LineRule {
  readonly re: RegExp
  readonly kind: SymbolKind
}

interface LanguageSupport {
  readonly extensions: readonly string[]
  readonly rules: readonly LineRule[]
}

const TS_RULES: readonly LineRule[] = [
  // `function*` is a declaration too, with or without space around the star (`function*gen`, `function * gen`).
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function(?:\s*\*\s*|\s+)([A-Za-z_$][\w$]*)/, kind: "function" },
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: "class" },
  { re: /^\s*(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: "interface" },
  // Generic arguments may nest (`Map<string, number>`, `Array<Map<...>>`); fn-type arrows (`=>`) inside the parameter list do not close it.
  { re: /^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)(?:\s*<(?:=>|[^<>]|<(?:[^<>]|=>)*>|<(?:[^<>]|=>)*<(?:[^<>]|=>)*>(?:[^<>]|=>)*>|<(?:[^<>]|=>)*<(?:[^<>]|=>)*<(?:[^<>]|=>)*>(?:[^<>]|=>)*>(?:[^<>]|=>)*>)*>)?\s*=/, kind: "type" },
  { re: /^\s*(?:export\s+)?(?:declare\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: "enum" },
  { re: /^\s*(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][\w$]*)/, kind: "namespace" },
  // const/let/var lines are handled by tsVariableNames below, which yields every declarator.
]

const GO_RULES: readonly LineRule[] = [
  { re: /^func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)/, kind: "function" },
  { re: /^type\s+([A-Za-z_]\w*)\s+struct\b/, kind: "struct" },
  { re: /^type\s+([A-Za-z_]\w*)\s+interface\b/, kind: "interface" },
  { re: /^type\s+([A-Za-z_]\w*)/, kind: "type" },
  { re: /^(?:const|var)\s+([A-Za-z_]\w*)/, kind: "const" },
]

const RUST_RULES: readonly LineRule[] = [
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/, kind: "function" },
  { re: /^\s*(?:pub\s+)?struct\s+([A-Za-z_]\w*)/, kind: "struct" },
  { re: /^\s*(?:pub\s+)?enum\s+([A-Za-z_]\w*)/, kind: "enum" },
  { re: /^\s*(?:pub\s+)?trait\s+([A-Za-z_]\w*)/, kind: "trait" },
  { re: /^\s*(?:pub\s+)?type\s+([A-Za-z_]\w*)/, kind: "type" },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static(?:\s+mut)?)\s+([A-Za-z_]\w*)/, kind: "const" },
]

const LANGUAGES: ReadonlyMap<LanguageId, LanguageSupport> = new Map([
  ["typescript", { extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"], rules: TS_RULES }],
  ["python", { extensions: [".py"], rules: [] }],
  ["go", { extensions: [".go"], rules: GO_RULES }],
  ["rust", { extensions: [".rs"], rules: RUST_RULES }],
])

const EXTENSION_LANGUAGE: ReadonlyMap<string, LanguageId> = new Map(
  [...LANGUAGES.entries()].flatMap(([id, support]) => support.extensions.map((extension) => [extension, id] as const)),
)

export const detectLanguage = (path: string): LanguageId | null => {
  const dot = path.lastIndexOf(".")
  if (dot < 0) return null
  return EXTENSION_LANGUAGE.get(path.slice(dot).toLowerCase()) ?? null
}

/** Skip a quoted literal starting at `start`; an unterminated one runs to end of line. */
const skipQuoted = (line: string, start: number): number => {
  const quote = line[start]
  let index = start + 1
  while (index < line.length) {
    if (line[index] === "\\") index += 2
    else if (line[index] === quote) return index + 1
    else index += 1
  }
  return line.length
}

/**
 * Advance from `start` to the next top-level `,`/`;` (plus `=` when `stopAtEquals`), a `//`
 * comment, or end of line. Separators inside nested ()/[]/{} (and, for annotations, <...>) or
 * inside a quoted literal never end the segment. In annotation mode a `=>` fn-type arrow is
 * consumed as a unit, so its `>` neither closes a generic list nor reads as an initializer.
 */
const scanDeclaratorSegment = (line: string, start: number, stopAtEquals: boolean, angles: boolean): number => {
  let index = start
  let round = 0
  let square = 0
  let curly = 0
  let angle = 0
  while (index < line.length) {
    const ch = line[index] ?? ""
    if (ch === "'" || ch === '"' || ch === "`") {
      index = skipQuoted(line, index)
      continue
    }
    if (ch === "/" && line[index + 1] === "/") break
    if (angles && ch === "=" && line[index + 1] === ">") {
      index += 2
      continue
    }
    if (round + square + curly + angle === 0 && (ch === "," || ch === ";" || (stopAtEquals && ch === "="))) break
    if (ch === "(") round += 1
    else if (ch === ")") round = Math.max(0, round - 1)
    else if (ch === "[") square += 1
    else if (ch === "]") square = Math.max(0, square - 1)
    else if (ch === "{") curly += 1
    else if (ch === "}") curly = Math.max(0, curly - 1)
    else if (angles && ch === "<") angle += 1
    else if (angles && ch === ">") angle = Math.max(0, angle - 1)
    index += 1
  }
  return index
}

const skipSpaces = (line: string, start: number): number => {
  let index = start
  while (line[index] === " " || line[index] === "\t") index += 1
  return index
}

/**
 * Names declared by a const/let/var line: every declarator on it, not just the first.
 * Null when the line is not a variable declaration; [] when it is one whose first plain
 * binding cannot be read (destructuring). A plain const without an initializer is not a
 * declaration and ends the scan; ambient `declare const` may omit the initializer.
 */
const tsVariableNames = (line: string): string[] | null => {
  const prefix = line.match(/^\s*(?:export\s+)?(declare\s+)?(const|let|var)\s+/)
  if (!prefix) return null
  const ambient = prefix[1] !== undefined
  const keyword = prefix[2]
  let index = prefix[0].length
  const names: string[] = []
  for (;;) {
    index = skipSpaces(line, index)
    const name = line.slice(index).match(/^[A-Za-z_$][\w$]*/)?.[0]
    if (!name) return names
    index = skipSpaces(line, index + name.length)
    if (line[index] === ":") index = skipSpaces(line, scanDeclaratorSegment(line, index + 1, true, true))
    let initialized = false
    if (line[index] === "=" && line[index + 1] !== ">" && line[index + 1] !== "=") {
      initialized = true
      index = scanDeclaratorSegment(line, index + 1, false, false)
    }
    if (keyword === "const" && !ambient && !initialized) return names
    names.push(name)
    index = skipSpaces(line, index)
    if (line[index] !== ",") return names
    index += 1
  }
}

const matchLines = (
  path: string,
  content: string,
  rules: readonly LineRule[],
  variableNames?: (line: string) => string[] | null,
): FileSymbol[] => {
  const symbols: FileSymbol[] = []
  const lines = content.split("\n")
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    const declared = variableNames?.(line)
    if (declared) {
      for (const name of declared) symbols.push({ path, name, kind: "const", line: index + 1 })
      continue
    }
    for (const rule of rules) {
      const name = line.match(rule.re)?.[1]
      if (name) {
        symbols.push({ path, name, kind: rule.kind, line: index + 1 })
        break
      }
    }
  }
  return symbols
}

/** Python needs the indentation to tell a module function from a method; the rest are flat rules. */
const pythonSymbols = (path: string, content: string): FileSymbol[] => {
  const symbols: FileSymbol[] = []
  const lines = content.split("\n")
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    const match = line.match(/^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/)
    if (match) {
      const indent = match[1] ?? ""
      const keyword = match[2]
      const name = match[3]
      if (!name) continue
      const kind: SymbolKind = keyword === "class" ? "class" : indent.length === 0 ? "function" : "method"
      symbols.push({ path, name, kind, line: index + 1 })
      continue
    }
    // A module-level assignment is a value declaration, like TS const/let/var; indented ones are locals.
    const assigned = line.match(/^([A-Za-z_]\w*)(?:\s*:\s*[^=]+)?\s*=(?!=)/)?.[1]
    if (assigned) symbols.push({ path, name: assigned, kind: "const", line: index + 1 })
  }
  return symbols
}

export const extractSymbols = (language: LanguageId, path: string, content: string): FileSymbol[] => {
  if (language === "python") return pythonSymbols(path, content)
  if (language === "typescript") return matchLines(path, content, TS_RULES, tsVariableNames)
  return matchLines(path, content, LANGUAGES.get(language)?.rules ?? [])
}

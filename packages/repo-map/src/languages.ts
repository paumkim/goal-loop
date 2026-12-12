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
  // `const enum` is an enum, not a const: the variable scan below must not read it as one.
  { re: /^\s*(?:export\s+)?(?:declare\s+)?const\s+enum\s+([A-Za-z_$][\w$]*)/, kind: "enum" },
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
  // A restricted visibility (`pub(crate)`, `pub(super)`, `pub(in path)`) is still a declaration.
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/, kind: "struct" },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/, kind: "enum" },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/, kind: "trait" },
  // A module declaration is a named item too, inline (`mod m { … }`) or file-backed (`mod m;`).
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/, kind: "namespace" },
  // A union is an aggregate type like a struct; its fields overlap instead of stacking.
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?union\s+([A-Za-z_]\w*)/, kind: "struct" },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/, kind: "type" },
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

/** Skip a regex literal at `start`: escapes and `[...]` classes (a `/` there never closes it) belong to it, as do trailing flags. An unterminated one runs to end of line. */
const skipRegexLiteral = (line: string, start: number): number => {
  let index = start + 1
  let insideClass = false
  while (index < line.length) {
    const ch = line[index] ?? ""
    if (ch === "\\") {
      index += 2
      continue
    }
    if (ch === "/" && !insideClass) {
      index += 1
      break
    }
    if (ch === "[") insideClass = true
    else if (ch === "]") insideClass = false
    index += 1
  }
  while (/[A-Za-z]/.test(line[index] ?? "")) index += 1
  return index
}

/** Keywords after which an expression (so a regex literal) is expected, never a divided value. */
const REGEX_AFTER_KEYWORDS: ReadonlySet<string> = new Set([
  "await", "case", "delete", "do", "else", "in", "instanceof", "new", "of", "return", "throw", "typeof", "void", "yield",
])

/**
 * Whether the `/` at `start` opens a regex literal rather than dividing a value, judged by the
 * previous significant token: after a value (identifier, number, `)`, `]`, `}`, a closing quote, or
 * `++`/`--` on a value) it divides; after an operator, opener, separator, or an expecting keyword
 * (`return /re/`) it opens a literal.
 */
const regexLiteralAt = (line: string, start: number): boolean => {
  let previous = start - 1
  while (line[previous] === " " || line[previous] === "\t") previous -= 1
  if (previous < 0) return true
  const previousChar = line[previous] ?? ""
  if (/[A-Za-z0-9_$]/.test(previousChar)) {
    let wordStart = previous
    while (wordStart > 0 && /[\w$]/.test(line[wordStart - 1] ?? "")) wordStart -= 1
    return REGEX_AFTER_KEYWORDS.has(line.slice(wordStart, previous + 1))
  }
  if ((previousChar === "+" || previousChar === "-") && line[previous - 1] === previousChar) {
    let beforePair = previous - 2
    while (line[beforePair] === " " || line[beforePair] === "\t") beforePair -= 1
    if (beforePair < 0) return true
    return !/[A-Za-z0-9_$)\]}'"`]/.test(line[beforePair] ?? "")
  }
  return !/[)\]}'"`]/.test(previousChar)
}

/**
 * Advance from `start` to the next top-level `,`/`;` (plus `=` when `stopAtEquals`), a `//`
 * comment, or end of line. Separators inside nested ()/[]/{} (and, for annotations, <...>) or
 * inside a quoted or regex literal never end the segment. In annotation mode a `=>` fn-type arrow is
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
    if (ch === "/" && regexLiteralAt(line, index)) {
      index = skipRegexLiteral(line, index)
      continue
    }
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

const identifierAt = (line: string, start: number): string | null => line.slice(start).match(/^[A-Za-z_$][\w$]*/)?.[0] ?? null

/**
 * Advance to the next entry boundary inside a binding pattern: a top-level `,`, the enclosing
 * `}`/`]`, an unmatched `)`, a comment, or end of line. Used to skip a default value (whose
 * identifiers are reads, not bindings) and to resync after a malformed entry.
 */
const skipToPatternEntryEnd = (line: string, start: number): number => {
  let index = start
  let round = 0
  let square = 0
  let curly = 0
  while (index < line.length) {
    const ch = line[index] ?? ""
    if (ch === "'" || ch === '"' || ch === "`") {
      index = skipQuoted(line, index)
      continue
    }
    if (ch === "/" && line[index + 1] === "/") break
    if (ch === "/" && regexLiteralAt(line, index)) {
      index = skipRegexLiteral(line, index)
      continue
    }
    if (round + square + curly === 0 && (ch === "," || ch === ";" || ch === "}" || ch === "]" || ch === ")")) break
    if (ch === "(") round += 1
    else if (ch === ")") round = Math.max(0, round - 1)
    else if (ch === "[") square += 1
    else if (ch === "]") square = Math.max(0, square - 1)
    else if (ch === "{") curly += 1
    else if (ch === "}") curly = Math.max(0, curly - 1)
    index += 1
  }
  return index
}

/** Skip a computed-key bracket starting at `start` (`[...]`), quotes and nesting included. */
const skipComputedKey = (line: string, start: number): number => {
  let index = start
  let square = 0
  let curly = 0
  let round = 0
  while (index < line.length) {
    const ch = line[index] ?? ""
    if (ch === "'" || ch === '"' || ch === "`") {
      index = skipQuoted(line, index)
      continue
    }
    if (ch === "/" && line[index + 1] === "/") return line.length
    if (ch === "/" && regexLiteralAt(line, index)) {
      index = skipRegexLiteral(line, index)
      continue
    }
    if (ch === "(") round += 1
    else if (ch === ")") round = Math.max(0, round - 1)
    else if (ch === "{") curly += 1
    else if (ch === "}") curly = Math.max(0, curly - 1)
    else if (ch === "[") square += 1
    else if (ch === "]") {
      square -= 1
      if (square <= 0) return index + 1
    }
    index += 1
  }
  return index
}

/**
 * Binding names of a `{...}`/`[...]` pattern starting at `start`, plus the index just past it.
 * Object property keys (`renamed` in `{p: renamed}`, computed and quoted keys included) are not
 * bindings; the target after `:` is. Defaults (`= expr`) bind nothing new, so they are skipped.
 */
const scanBindingPattern = (line: string, start: number): { names: readonly string[]; end: number } => {
  const close = line[start] === "{" ? "}" : "]"
  const names: string[] = []
  let index = start + 1
  const readTarget = (): void => {
    index = skipSpaces(line, index)
    const ch = line[index]
    if (ch === "{" || ch === "[") {
      const nested = scanBindingPattern(line, index)
      names.push(...nested.names)
      index = nested.end
      return
    }
    const identifier = identifierAt(line, index)
    if (identifier) {
      names.push(identifier)
      index += identifier.length
    } else if (index < line.length) {
      index = skipToPatternEntryEnd(line, index)
    }
  }
  const skipDefault = (): void => {
    index = skipSpaces(line, index)
    if (line[index] === "=" && line[index + 1] !== ">" && line[index + 1] !== "=") index = skipToPatternEntryEnd(line, index + 1)
  }
  for (;;) {
    index = skipSpaces(line, index)
    if (index >= line.length) return { names, end: index }
    if (line[index] === close) return { names, end: index + 1 }
    if (line[index] === ",") {
      index += 1
      continue
    }
    if (line.startsWith("...", index)) {
      index += 3
      readTarget()
    } else if (line[start] === "{") {
      const ch = line[index] ?? ""
      if (ch === "'" || ch === '"' || ch === "`") {
        index = skipSpaces(line, skipQuoted(line, index))
        if (line[index] === ":") {
          index += 1
          readTarget()
          skipDefault()
        }
      } else if (ch === "[") {
        index = skipSpaces(line, skipComputedKey(line, index))
        if (line[index] === ":") {
          index += 1
          readTarget()
          skipDefault()
        }
      } else if (ch === "{" || /[0-9]/.test(ch)) {
        if (ch === "{") {
          readTarget()
          skipDefault()
        } else {
          index += line.slice(index).match(/^[\w.]+/)?.[0].length ?? 1
          index = skipSpaces(line, index)
          if (line[index] === ":") {
            index += 1
            readTarget()
            skipDefault()
          }
        }
      } else {
        const identifier = identifierAt(line, index)
        if (!identifier) {
          index = skipToPatternEntryEnd(line, index)
        } else {
          index += identifier.length
          const afterIdentifier = skipSpaces(line, index)
          if (line[afterIdentifier] === ":") {
            index = afterIdentifier + 1
            readTarget()
          } else {
            names.push(identifier)
            index = afterIdentifier
          }
          skipDefault()
        }
      }
    } else {
      readTarget()
      skipDefault()
    }
    index = skipSpaces(line, index)
    if (index < line.length && line[index] !== "," && line[index] !== close) {
      const resynced = skipToPatternEntryEnd(line, index)
      index = resynced > index ? resynced : index + 1
    }
  }
}

/**
 * Names declared by a const/let/var line: every declarator on it, not just the first, and every
 * binding a destructuring declarator declares. Null when the line is not a variable declaration.
 * A plain const without an initializer is not a declaration and ends the scan; ambient
 * `declare const` may omit the initializer.
 */
const tsVariableNames = (line: string): string[] | null => {
  const prefix = line.match(/^\s*(?:export\s+)?(declare\s+)?(const|let|var)\s+(?!enum\b)/)
  if (!prefix) return null
  const ambient = prefix[1] !== undefined
  const keyword = prefix[2]
  let index = prefix[0].length
  const names: string[] = []
  for (;;) {
    index = skipSpaces(line, index)
    let bindingNames: readonly string[]
    if (line[index] === "{" || line[index] === "[") {
      const pattern = scanBindingPattern(line, index)
      bindingNames = pattern.names
      index = pattern.end
    } else {
      const name = identifierAt(line, index)
      if (!name) return names
      bindingNames = [name]
      index += name.length
    }
    index = skipSpaces(line, index)
    if (line[index] === ":") index = skipSpaces(line, scanDeclaratorSegment(line, index + 1, true, true))
    let initialized = false
    if (line[index] === "=" && line[index + 1] !== ">" && line[index + 1] !== "=") {
      initialized = true
      index = scanDeclaratorSegment(line, index + 1, false, false)
    }
    if (keyword === "const" && !ambient && !initialized) return names
    names.push(...bindingNames)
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

/**
 * Go grouped declarations (`type (`, `const (`, `var (`) put every name on its own indented line,
 * where the flat rules above cannot see them. Struct/interface bodies open braces inside a group,
 * so entries are only read at brace depth zero, and the group closes on the first `)` line.
 */
const goSymbols = (path: string, content: string): FileSymbol[] => {
  const symbols: FileSymbol[] = []
  const lines = content.split("\n")
  let group: "type" | "const" | "var" | null = null
  let depth = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (group) {
      if (depth === 0 && /^\s*\)/.test(line)) {
        group = null
        continue
      }
      const entry = depth === 0 ? line.match(/^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(.*)$/) : null
      if (entry) {
        const names = (entry[1] ?? "").split(/\s*,\s*/).filter((name) => name.length > 0)
        const rest = entry[2] ?? ""
        if (group === "type") {
          const kind: SymbolKind = /^struct\b/.test(rest) ? "struct" : /^interface\b/.test(rest) ? "interface" : "type"
          const name = names[0]
          if (name) symbols.push({ path, name, kind, line: index + 1 })
        } else {
          for (const name of names) symbols.push({ path, name, kind: "const", line: index + 1 })
        }
      }
      depth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
      if (depth < 0) depth = 0
      continue
    }
    // A single-line group (`type ( A int )`) is left unparsed rather than left open past its line.
    const opener = line.match(/^(type|const|var)\s+\(/)
    if (opener && !line.slice(opener[0].length).includes(")")) {
      group = opener[1] as "type" | "const" | "var"
      depth = 0
      continue
    }
    for (const rule of GO_RULES) {
      const name = line.match(rule.re)?.[1]
      if (name) {
        symbols.push({ path, name, kind: rule.kind, line: index + 1 })
        break
      }
    }
  }
  return symbols
}

export const extractSymbols = (language: LanguageId, path: string, content: string): FileSymbol[] => {
  if (language === "python") return pythonSymbols(path, content)
  if (language === "go") return goSymbols(path, content)
  if (language === "typescript") return matchLines(path, content, TS_RULES, tsVariableNames)
  return matchLines(path, content, LANGUAGES.get(language)?.rules ?? [])
}

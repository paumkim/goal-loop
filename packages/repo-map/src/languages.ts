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
  // Ambient `declare const` has no initializer; a plain const without one is not a declaration. Object-type annotations may contain `;`/`,` inside braces, with one nested brace level.
  { re: /^\s*(?:export\s+)?declare\s+const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*(?:\{(?:[^{}]|\{[^{}]*\})*\}|[^=;,])+)?\s*(?:[=;,]|\/\/|$)/, kind: "const" },
  { re: /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*(?:\{(?:[^{}]|\{[^{}]*\})*\}|[^=;])+)?\s*=/, kind: "const" },
  // let/var may omit the initializer, so the terminator is `=`, `;`, `,`, a comment, or end of line.
  { re: /^\s*(?:export\s+)?(?:declare\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:\s*(?:\{(?:[^{}]|\{[^{}]*\})*\}|[^=;,])+)?\s*(?:[=;,]|\/\/|$)/, kind: "const" },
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

const matchLines = (path: string, content: string, rules: readonly LineRule[]): FileSymbol[] => {
  const symbols: FileSymbol[] = []
  const lines = content.split("\n")
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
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
  return matchLines(path, content, LANGUAGES.get(language)?.rules ?? [])
}

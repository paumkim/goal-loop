#!/usr/bin/env bun
/**
 * codequality: zero-dependency complexity gate for `src/`, in the spirit of
 * `baml codequality`: tests, cognitive/cyclomatic complexity, nesting, path
 * estimates, exits and function count — as one small table.
 *
 * Function bodies are found by a small token scan over comment- and string-free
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
// Deliberate raise for the explicit-state refactors (state-machine-audit): encoding states as
// unions adds one branch per state. Current totals are 5626 cognitive and 2308 exits.
// Deliberate raise for the session sandbox (session-sandbox-guard): policy parsing, path
// extraction and the deny guard are branch-heavy by nature, and compressing their conditions
// further would trade readability for a few points. Totals after it: 5715 cognitive,
// 5267 cyclomatic, 2355 exits.
// Deliberate raise for the peer-merge park (peer-merge-park): deciding a wait reads the merge
// holder, the lease heartbeat and the FIFO turn as one guarded chain, and the tick-side park
// adds its own bounded read. Compressing those conditions would hide the fail-open rules.
// Totals after it: 5785 cognitive, 5332 cyclomatic, 2386 exits.
export const CAPS: Caps = {
  functions: 1303,
  worstCognitive: 142,
  totalCognitive: 5785,
  worstCyclomatic: 58,
  totalCyclomatic: 5332,
  maxNesting: 6,
  worstNpath: 3350,
  worstExits: 28,
  totalExits: 2386,
}

const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "with", "else", "return", "function"])

/** Words that take a parenthesized operand but never name a function or method. */
const NON_METHOD_WORDS = new Set([...KEYWORDS, "async", "await", "typeof", "new", "yield", "void", "delete", "in", "of", "instanceof", "as", "satisfies", "keyof", "readonly"])

/** Same-line modifiers that prove a following keyword names a method: `get if()`, `async if(x)`. */
const METHOD_MODIFIERS = new Set(["get", "set", "async", "static"])

/** Keywords after which an operand (so possibly a regex) may follow; any other word ends an operand. */
const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await", "throw",
])

/** Characters after which a `/` opens a regex literal rather than a division. */
const REGEX_PREFIX_CHARS = "(,=:[!&|?{};%+-*~^<>/"

/** Index just past the regex literal starting at `start`: escapes, a character class and flags included. */
const regexEnd = (code: string, start: number): number => {
  let cursor = start + 1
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
  return cursor
}

/** Index just past the `'`/`"` string starting at `start` (escapes included, unterminated runs to the end). */
const quotedEnd = (code: string, start: number): number => {
  const quote = code[start] ?? ""
  let index = start + 1
  while (index < code.length) {
    const ch = code[index] ?? ""
    if (ch === "\\") index += 2
    else if (ch === quote) return index + 1
    else index += 1
  }
  return code.length
}

/**
 * Index just past the template literal starting at `start`. Template text ends at an
 * unescaped backtick; a `${…}` expression is skipped as a balanced group so nested
 * templates, strings, comments and regex literals inside it never end the outer
 * template early. A regex is only opened where an operand can start (`(/"/`,
 * `return /x/`), so a division inside the expression stays a division.
 */
const templateEnd = (code: string, start: number): number => {
  let index = start + 1
  let depth = 0
  let last = ""
  let word = ""
  while (index < code.length) {
    const ch = code[index] ?? ""
    const next = code[index + 1] ?? ""
    if (ch === "\\") {
      index += 2
      continue
    }
    if (depth === 0) {
      if (ch === "`") return index + 1
      if (ch === "$" && next === "{") {
        depth = 1
        last = "{"
        word = ""
        index += 2
        continue
      }
      index += 1
      continue
    }
    if (ch === "{") {
      depth += 1
      last = ch
      word = ""
    } else if (ch === "}") {
      depth -= 1
      last = ch
      word = ""
    } else if (ch === "`") {
      index = templateEnd(code, index)
      last = ch
      word = ""
      continue
    } else if (ch === '"' || ch === "'") {
      index = quotedEnd(code, index)
      last = ch
      word = ""
      continue
    } else if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", index)
      index = end === -1 ? code.length : end
      continue
    } else if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", index + 2)
      index = end === -1 ? code.length : end + 2
      continue
    } else if (ch === "/" && (REGEX_PREFIX_CHARS.includes(last) || REGEX_PREFIX_KEYWORDS.has(word))) {
      index = regexEnd(code, index)
      last = ch
      word = ""
      continue
    } else if (/\s/.test(ch)) {
      // Whitespace separates tokens but does not end an operand.
    } else if (/[A-Za-z_$]/.test(ch)) {
      word += ch
      last = ch
    } else {
      last = ch
      word = ""
    }
    index += 1
  }
  return code.length
}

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
    if (ch === "`") {
      const end = templateEnd(code, index)
      blank(code.slice(index, end))
      index = end
      continue
    }
    if (ch === '"' || ch === "'") {
      const end = quotedEnd(code, index)
      blank(code.slice(index, end))
      index = end
      continue
    }
    if (ch === "/" && (last === "" || REGEX_PREFIX_CHARS.includes(last) || REGEX_PREFIX_KEYWORDS.has(lastWord))) {
      const end = regexEnd(code, index)
      blank(code.slice(index, end))
      index = end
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

/** Closer for each opener the signature scan balances. */
const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "<": ">" }

/**
 * Index of the closer matching the opener at `open`, or the end of the code when unclosed.
 * Inside a generic list a `>` that belongs to `=>` never closes it, so `T extends () => void`
 * balances as one list.
 */
const matching = (code: string, open: number): number => {
  const opener = code[open] ?? ""
  const closer = CLOSERS[opener]
  if (closer === undefined) return open
  let depth = 0
  for (let index = open; index < code.length; index += 1) {
    const ch = code[index]
    if (ch === opener) depth += 1
    else if (ch === closer && !(opener === "<" && code[index - 1] === "=")) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return code.length
}

const matchingBrace = (code: string, open: number): number => matching(code, open)

const skipSpace = (code: string, from: number): number => {
  let index = from
  while (index < code.length && /\s/.test(code[index] ?? "")) index += 1
  return index
}

/** Skip spaces and tabs only: a block-bodied arrow keeps its `{` on the `=>` line. */
const sameLine = (code: string, from: number): number => {
  let index = from
  while (code[index] === " " || code[index] === "\t") index += 1
  return index
}

/** Last non-space character before `from`, with its index (spaces around a token are not part of it). */
const previousToken = (code: string, from: number): { readonly ch: string; readonly at: number } => {
  let index = from - 1
  while (index >= 0 && /\s/.test(code[index] ?? "")) index -= 1
  return { ch: code[index] ?? "", at: index }
}

/** The word before `from` (spaces skipped), with where it starts; undefined when no word precedes. */
const previousWord = (code: string, from: number): { readonly word: string; readonly at: number } | undefined => {
  let index = from - 1
  while (index >= 0 && /\s/.test(code[index] ?? "")) index -= 1
  const end = index + 1
  while (index >= 0 && /[A-Za-z0-9_$]/.test(code[index] ?? "")) index -= 1
  return end > index + 1 ? { word: code.slice(index + 1, end), at: index + 1 } : undefined
}

/** Words that may lead a type member (`readonly name: T`, `new (): T`) but never a statement. */
const TYPE_MEMBER_MODIFIERS = new Set(["readonly", "new", "get", "set"])

/** Words that may start a type but are not a type on their own: `new () => T`, `typeof x`. */
const TYPE_OPERATOR_WORDS = new Set(["asserts", "infer", "keyof", "new", "readonly", "typeof", "unique"])

/**
 * Whether the brace group at `brace` reads as a type literal: its first member is a
 * property (`name:` / `name?:`), a method (`name(...):`), a generic method, an index
 * signature (`[key: …]:`) or a call signature (`(...):`). A group that starts with a
 * statement or a bare expression reads as a block body instead. A keyword is judged by
 * the same shape rules as any other word: `{ return: T }` and `{ return(): T }` are
 * members, while `{ return x }` and `{ if (x) { } }` are statements.
 */
const looksLikeTypeLiteral = (code: string, brace: number): boolean => {
  let index = skipSpace(code, brace + 1)
  if (code[index] === "[") return code[skipSpace(code, matching(code, index) + 1)] === ":"
  if (code[index] === "(") return code[skipSpace(code, matching(code, index) + 1)] === ":"
  for (;;) {
    const modifier = /^[A-Za-z_$][\w$]*/.exec(code.slice(index))?.[0] ?? ""
    const next = skipSpace(code, index + modifier.length)
    // A modifier only leads a member when another word follows: `{ get: T }` names a property.
    if (!TYPE_MEMBER_MODIFIERS.has(modifier) || !/^[A-Za-z_$]/.test(code[next] ?? "")) break
    index = next
  }
  const word = /^[A-Za-z_$][\w$]*/.exec(code.slice(index))?.[0] ?? ""
  if (word === "") return false
  index = skipSpace(code, index + word.length)
  if (code[index] === "?") index = skipSpace(code, index + 1)
  if (code[index] === ":") {
    const typeStart = skipSpace(code, index + 1)
    const typeWord = /^[A-Za-z_$][\w$]*/.exec(code.slice(typeStart))?.[0] ?? ""
    // A labeled statement, not a member: no type is `name(`, except after a type operator
    // (`{ get: new () => T }`, `{ get: typeof x }`). `{ get: run() }` is a block.
    if (typeWord !== "" && !TYPE_OPERATOR_WORDS.has(typeWord) && code[skipSpace(code, typeStart + typeWord.length)] === "(") return false
    return !KEYWORDS.has(typeWord)
  }
  if (code[index] === "(") return code[skipSpace(code, matching(code, index) + 1)] === ":"
  if (code[index] === "<") {
    const open = skipSpace(code, matching(code, index) + 1)
    return code[open] === "(" && code[skipSpace(code, matching(code, open) + 1)] === ":"
  }
  return false
}

/**
 * Body brace after a parameter list, or undefined for a signature with no body. The return
 * type may hold balanced groups (`Promise<{ a }>`, `() => void`, `{ a: string }[]`): a brace
 * group that keeps the type going is a type literal, and the first top-level brace after the
 * type is the body. A brace directly after `:` is always a type literal, never a body.
 */
const bodyAfterParams = (code: string, closeParen: number): number | undefined => {
  let index = skipSpace(code, closeParen + 1)
  if (code[index] !== ":") return code[index] === "{" ? index : undefined
  index = skipSpace(code, index + 1)
  let angle = 0
  let bracket = 0
  let paren = 0
  while (index < code.length) {
    const ch = code[index] ?? ""
    if (ch === "<") angle += 1
    else if (ch === ">" && angle > 0 && code[index - 1] !== "=") angle -= 1
    else if (ch === "[") bracket += 1
    else if (ch === "]" && bracket > 0) bracket -= 1
    else if (ch === "(") paren += 1
    else if (ch === ")" && paren > 0) paren -= 1
    else if ((ch === ")" || ch === ";" || ch === ",") && angle === 0 && bracket === 0 && paren === 0) return undefined
    else if (ch === "\n" && angle === 0 && bracket === 0 && paren === 0) {
      // A signature ends at the line break unless the type visibly continues or the body starts there.
      const next = skipSpace(code, index)
      if (code[next] !== "{" && code[next] !== "|" && code[next] !== "&" && !(code[next] === "=" && code[next + 1] === ">")) return undefined
      index = next
      continue
    } else if (ch === "=" && code[index + 1] === ">") {
      index += 2
      continue
    } else if (ch === "{") {
      const end = matching(code, index)
      if (angle === 0 && bracket === 0 && paren === 0) {
        const after = skipSpace(code, end + 1)
        const previous = previousToken(code, index)
        const afterArrow = previous.ch === ">" && code[previous.at - 1] === "="
        // A brace after a union operator is the body unless it reads as a type member,
        // so `: "a" | "b" {` ends the signature while `: A | { x: T } {` keeps it open.
        const union = previous.ch === "|" || previous.ch === "&"
        const typeContinues = (":|&<([,".includes(previous.ch) && (!union || looksLikeTypeLiteral(code, index))) || afterArrow
        const followedByType = code[after] === "{" || code[after] === "|" || code[after] === "&" || code[after] === "[" || (code[after] === "=" && code[after + 1] === ">")
        if (typeContinues || followedByType) {
          index = end + 1
          continue
        }
        return index
      }
      index = end + 1
      continue
    }
    index += 1
  }
  return undefined
}

/**
 * Body brace of an arrow whose return type starts at `from`: the type is scanned like
 * `bodyAfterParams`, but the arrow's `=>` must follow it, so a brace reached after a
 * top-level `=>` is the body. Undefined when no body follows (expression-bodied arrow).
 */
const arrowBodyAfterType = (code: string, from: number): number | undefined => {
  let index = from
  let angle = 0
  let bracket = 0
  let paren = 0
  let sawArrow = false
  let lastArrow = -1
  while (index < code.length) {
    const ch = code[index] ?? ""
    if (ch === "<") angle += 1
    else if (ch === ">" && angle > 0 && code[index - 1] !== "=") angle -= 1
    else if (ch === "[") bracket += 1
    else if (ch === "]" && bracket > 0) bracket -= 1
    else if (ch === "(") paren += 1
    else if (ch === ")" && paren > 0) paren -= 1
    else if ((ch === ")" || ch === ";" || ch === ",") && angle === 0 && bracket === 0 && paren === 0) return undefined
    else if (ch === "\n" && angle === 0 && bracket === 0 && paren === 0) {
      const next = skipSpace(code, index)
      if (code[next] !== "{" && code[next] !== "|" && code[next] !== "&" && !(code[next] === "=" && code[next + 1] === ">")) return undefined
      index = next
      continue
    } else if (ch === "=" && code[index + 1] === ">") {
      if (angle === 0 && bracket === 0 && paren === 0) {
        sawArrow = true
        lastArrow = index
      }
      index += 2
      continue
    } else if (ch === "{") {
      const end = matching(code, index)
      if (angle === 0 && bracket === 0 && paren === 0) {
        const after = skipSpace(code, end + 1)
        const previous = previousToken(code, index)
        const union = previous.ch === "|" || previous.ch === "&"
        const typeContinues = ":|&<([,".includes(previous.ch) && (!union || looksLikeTypeLiteral(code, index))
        const followedByType = code[after] === "{" || code[after] === "|" || code[after] === "&" || code[after] === "[" || (code[after] === "=" && code[after + 1] === ">")
        if (typeContinues || followedByType) {
          index = end + 1
          continue
        }
        // An expression-bodied arrow can be followed by an unrelated block; only a brace
        // on the arrow's own line is the body (same convention as the untyped arrow path).
        if (sawArrow && lastArrow >= 0 && !code.slice(lastArrow, index).includes("\n")) return index
        return undefined
      }
      index = end + 1
      continue
    }
    index += 1
  }
  return undefined
}

/**
 * Name assigned to the arrow whose parameter construct starts at `paramsStart`
 * (`const name = (…) =>` or `const name = x =>`), or undefined for an anonymous callback.
 */
const nameBeforeArrow = (code: string, paramsStart: number): string | undefined => {
  let index = paramsStart - 1
  const back = (): void => {
    while (index >= 0 && /\s/.test(code[index] ?? "")) index -= 1
  }
  back()
  if (code[index] === ">") {
    let depth = 0
    for (; index >= 0; index -= 1) {
      if (code[index] === ">") depth += 1
      else if (code[index] === "<") {
        depth -= 1
        if (depth === 0) break
      }
    }
    index -= 1
    back()
  }
  const wordEnd = index + 1
  let wordStart = index
  while (wordStart >= 0 && /[A-Za-z_$]/.test(code[wordStart] ?? "")) wordStart -= 1
  if (code.slice(wordStart + 1, wordEnd) === "async") {
    index = wordStart
    back()
  }
  if (code[index] !== "=") return undefined
  index -= 1
  back()
  const nameEnd = index + 1
  while (index >= 0 && /[A-Za-z0-9_$]/.test(code[index] ?? "")) index -= 1
  const name = code.slice(index + 1, nameEnd)
  return name.length > 0 ? name : undefined
}

/**
 * Whether a keyword-shaped word at `nameAt` is proved a method by its own shape: a same-line
 * member modifier leads it (`get if()`, `async if(x)`) or a return type follows the params
 * (`return(): T`). A bare `if (x) { … }` stays a statement.
 */
const keywordNamesMethod = (code: string, nameAt: number, closeParen: number): boolean => {
  const previous = previousWord(code, nameAt)
  if (previous && METHOD_MODIFIERS.has(previous.word) && !code.slice(previous.at, nameAt).includes("\n")) return true
  return code[skipSpace(code, closeParen + 1)] === ":"
}

/** Brace-bodied functions, nested ones included; each decision is attributed to its innermost function. */
export const findFunctions = (code: string): Span[] => {
  const found = new Map<number, string>()
  const offer = (name: string | undefined, brace: number, proven = false): void => {
    if (name && KEYWORDS.has(name) && !proven) return
    if (!found.has(brace)) found.set(brace, name ?? "anonymous")
  }
  // function declarations and expressions: the keyword, an optional name and generic list, then params
  for (const match of code.matchAll(/\bfunction\b/g)) {
    let index = skipSpace(code, (match.index ?? 0) + match[0].length)
    if (code[index] === "*") index = skipSpace(code, index + 1)
    const named = /^[A-Za-z_$][\w$]*/.exec(code.slice(index))
    let name: string | undefined
    if (named) {
      name = named[0]
      index = skipSpace(code, index + name.length)
    }
    if (code[index] === "<") index = skipSpace(code, matching(code, index) + 1)
    if (code[index] !== "(") continue
    const brace = bodyAfterParams(code, matching(code, index))
    if (brace !== undefined) offer(name, brace)
  }
  // arrow functions with a parenthesized head: the parameter list, an optional return type, then `=>`
  for (const match of code.matchAll(/\(/g)) {
    const open = match.index ?? 0
    const close = matching(code, open)
    const index = skipSpace(code, close + 1)
    let brace: number | undefined
    if (code[index] === ":") brace = arrowBodyAfterType(code, index + 1)
    else if (code[index] === "=" && code[index + 1] === ">") {
      const body = sameLine(code, index + 2)
      // `(x) => { a: T }` in a type position is a return-type literal, not a block body.
      brace = code[body] === "{" && !looksLikeTypeLiteral(code, body) ? body : undefined
    }
    if (brace !== undefined) offer(nameBeforeArrow(code, open), brace)
  }
  // arrow functions with a bare parameter (`x =>`): only the body brace is needed
  for (const match of code.matchAll(/=>/g)) {
    const at = match.index ?? 0
    let index = at - 1
    while (index >= 0 && /\s/.test(code[index] ?? "")) index -= 1
    if (!/[A-Za-z0-9_$]/.test(code[index] ?? "")) continue
    let start = index
    while (start >= 0 && /[A-Za-z0-9_$]/.test(code[start] ?? "")) start -= 1
    const brace = sameLine(code, at + 2)
    if (code[brace] === "{") offer(nameBeforeArrow(code, start + 1), brace)
  }
  // methods (class, object literal, constructor): a name (word or numeric key), an optional generic list, then params
  for (const match of code.matchAll(/([A-Za-z_$][\w$]*|\d+(?:\.\d+)?)\s*/g)) {
    const name = match[1] ?? ""
    const nameAt = match.index ?? 0
    // Statement keywords stay in the running only for the shape proof below; other non-method
    // words (`async`, `typeof`, …) never name a method.
    if (NON_METHOD_WORDS.has(name) && !KEYWORDS.has(name)) continue
    const before = previousToken(code, nameAt)
    if (before.ch === ".") continue
    // A trailing digit run inside a longer token (`0x10`, `1e3`) is not a member name.
    if (/^\d/.test(name) && /[A-Za-z0-9_$]/.test(before.ch)) continue
    let index = nameAt + match[0].length
    if (code[index] === "<") index = skipSpace(code, matching(code, index) + 1)
    if (code[index] !== "(") continue
    const closeParen = matching(code, index)
    const brace = bodyAfterParams(code, closeParen)
    if (brace === undefined) continue
    // A method's body brace follows its params on the same line, or its name sits in member
    // position (`{ m() … }`, `, m() …`, `get m() …`). A call statement followed by a bare block
    // (`note(id)` then `{ … }`) is neither.
    const modifier = previousWord(code, nameAt)
    const memberPosition = "{,;".includes(before.ch) || (modifier !== undefined && METHOD_MODIFIERS.has(modifier.word) && !code.slice(modifier.at, nameAt).includes("\n"))
    if (!memberPosition && code.slice(closeParen, brace).includes("\n")) continue
    // A keyword names a method only when the shape proves it (a same-line modifier or a return
    // type); otherwise `if (x) { … }` is a statement, not a member.
    const proven = KEYWORDS.has(name) && keywordNamesMethod(code, nameAt, closeParen)
    if (KEYWORDS.has(name) && !proven) continue
    offer(name, brace, proven)
  }
  // computed method names (`[Symbol.asyncIterator]() { … }`): the balanced bracket, then params
  for (const match of code.matchAll(/\]\s*\(/g)) {
    const close = match.index ?? 0
    let open = close
    let depth = 0
    for (; open >= 0; open -= 1) {
      if (code[open] === "]") depth += 1
      else if (code[open] === "[") {
        depth -= 1
        if (depth === 0) break
      }
    }
    if (open < 0) continue
    const paren = skipSpace(code, close + 1)
    const brace = bodyAfterParams(code, matching(code, paren))
    if (brace === undefined) continue
    const inner = code.slice(open + 1, close)
    const words = [...inner.matchAll(/[A-Za-z_$][\w$]*/g)]
    offer(words.at(-1)?.[0], brace)
  }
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

/**
 * Read-only triage of TODO/FIXME/HACK/XXX/BUG/OPTIMIZE marker comments.
 *
 * Two halves, deliberately separated so tests can classify without I/O:
 *   - `classifyTodoCandidates` is pure over already-collected text files.
 *   - `collectTrackedTextFiles` is the only filesystem/git boundary, used by the audit script.
 *
 * The classifier is intentionally conservative. The repo contains many marker-shaped tokens
 * that are not debt: Roman-numeral workstream labels, `mktemp` `.XXXXXX` templates, base64
 * integrity hashes, lockfile bytes and task-definition prose. Those are counted as raw matches
 * ("before") but rejected as candidates ("after"), so the audit can show the reduction without
 * ever treating a definition of the task as an instance of it. "Before" means every raw marker
 * in every supplied file — including excluded paths — counted ahead of any filtering.
 *
 * Raw template-literal and backslash-continued quoted-string content in JS/TS files is rejected
 * the same way (`template-literal` / `quoted-string`): counted in "before", but it is string
 * content destined for other projects (scaffold output this repo seeds), not a comment in this
 * repo, so it is not debt here either. Markers in `${...}` interpolation code are still comments
 * in this repo and stay candidates.
 */

import { execFileSync } from "node:child_process"
import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"

/** Stable slug for a dedupe/id key (lowercase, trim, collapse separators). Local copy: the retired backlog ledger owned the original. */
function normalizeDedupeKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/** Debt marker words the triage searches for, in priority order. One list feeds both matchers. */
export const TODO_MARKERS = ["TODO", "FIXME", "HACK", "XXX", "BUG", "OPTIMIZE"] as const
type TodoMarker = (typeof TODO_MARKERS)[number]

export interface ScannedTextFile {
  readonly path: string
  readonly text: string
}

export interface TodoCandidate {
  readonly id: string
  readonly marker: TodoMarker
  readonly path: string
  readonly line: number
  readonly payload: string
}

type RejectReason = "excluded-path" | "workstream-label" | "no-payload" | "template-literal" | "quoted-string"

interface RejectedMarker {
  readonly path: string
  readonly line: number
  readonly reason: RejectReason
}

interface TodoTriageResult {
  /** Raw uppercase word-boundary marker matches before filtering. */
  readonly beforeCount: number
  /** Actionable marker comments after filtering. */
  readonly afterCount: number
  readonly candidates: readonly TodoCandidate[]
  readonly rejected: readonly RejectedMarker[]
}

/**
 * Paths that define the triage task or record append-only workstream history. The two triage
 * scripts carry marker words as prose, not debt; `glossary.md` joins `spec.md` because it is
 * scaffold-seeded by `glossaryTemplate()` and holds standing append-instructions rather than
 * debt, so whole-file exclusion is the accepted tradeoff, exactly as for the scaffold-seeded
 * spec file.
 */
const EXCLUDED_PATHS = new Set([
  "spec.md",
  "glossary.md",
  "spec-workstreams.md",
  "docs/changelog.html",
  "specs/archive/improvement-backlog.json",
  "docs/improvement-backlog.json",
  "script/diag/todo-triage-audit.ts",
  "script/diag/backlog-harvest.ts",
])

/** Path prefixes that contain definitions/runtime bookkeeping rather than source debt. */
const EXCLUDED_PREFIXES = ["docs/audits/", ".goal-loop/", ".term/", "worktree/", "node_modules/", "dist/"]

/** Lockfiles carry integrity hashes whose base64 payloads can contain marker-shaped tokens. */
const LOCKFILES = new Set(["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml"])

const MARKER = new RegExp(`\\b(${TODO_MARKERS.join("|")})\\b`, "g")
const PAYLOAD = new RegExp(`^\\s*(?://|/\\*|\\*|<!--|#)?\\s*\\b(${TODO_MARKERS.join("|")})\\b[:\\s-]+(.+)$`)
const ROMAN_LABEL = /^[IVXLCDM\s.,;:()/-]+$/i
const LONG_HASH = /^[A-Za-z0-9+/=_-]{40,}$/

function isExcludedPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase()
  const base = normalized.slice(normalized.lastIndexOf("/") + 1)
  return (
    EXCLUDED_PATHS.has(normalized) ||
    EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
    LOCKFILES.has(base)
  )
}

/**
 * False only when `path` resolves to a target outside `root`. A missing or unresolvable path
 * returns true so the read still reports it (a deleted tracked file is an anomaly, not a skip);
 * a tracked symlink to a host secret resolves outside and is refused.
 */
function resolvesInsideRoot(root: string, path: string): boolean {
  let target: string
  try {
    target = realpathSync(path)
  } catch {
    return true
  }
  try {
    const rel = relative(realpathSync(root), target)
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  } catch {
    return false
  }
}

/** Extensions whose backticks open template literals; in other files backticks are fences or raw strings. */
const TEMPLATE_LITERAL_PATH = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i

const IDENTIFIER_PART = /[A-Za-z0-9_$]/
/** Keywords after which an operand (so possibly a regex) may follow; other words end an operand. */
const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await",
  "throw",
])
type ScanFrameKind = "code" | "template" | "single-quote" | "double-quote" | "line-comment" | "block-comment" | "regex"

const LITERAL_REJECT_REASONS: Partial<Record<ScanFrameKind, RejectReason>> = {
  template: "template-literal",
  "single-quote": "quoted-string",
  "double-quote": "quoted-string",
}

interface ScanFrame {
  readonly kind: ScanFrameKind
  /** Interpolation code frames only: inner-brace depth; the closing brace at depth 0 returns to the template. */
  braceDepth: number
  /** Interpolation code frames only. */
  readonly isInterpolation: boolean
  /** Regex frames only: a slash inside `[...]` does not close the regex. */
  inCharacterClass: boolean
}

function isTemplateLiteralPath(path: string): boolean {
  return TEMPLATE_LITERAL_PATH.test(path.replace(/\\/g, "/"))
}

/**
 * Lines that begin inside a literal segment of JS/TS text, mapped to their rejection reason.
 *
 * A small mode-stack scanner (code / template / quote / comment / regex), not backtick parity
 * and not a compiler parse: `${` in a template pushes a code frame with brace depth, nested
 * templates inside an interpolation push a fresh template frame, and a backslash escapes the
 * next character in template, quote and regex modes so an escaped backtick or `${` never
 * closes or opens anything. Comments are pushed from code mode first, so a backtick or quote
 * inside a comment never opens a string or template. Whether `/` opens a regex is decided by
 * the previous significant token (a word, number, literal or object-closing brace means division;
 * a block-closing brace or control-head `)` means a statement may follow) so a regex is not read
 * as division and a division is not read as a regex.
 *
 * Single-quoted, double-quoted, regex and line-comment frames pop at a bare end-of-line — JS
 * forbids that newline in all of them. A backslash-continued newline instead keeps a quoted
 * string open and marks the next line as literal content; raw template segments behave the same
 * way. The residual hazard is a misread template entry swallowing following lines wholesale; it
 * fails open elsewhere rather than fabricating rejections, and no scaffold-shaped input in this
 * repo triggers it.
 *
 * Line numbers suffice instead of file offsets: the payload pattern anchors a marker at line
 * start (only spaces and an optional comment sigil before it), so a payload-matched marker
 * inside a raw segment sits on a line that began in that segment — a backtick, quote or `${`
 * before it on the same line would already break the anchor. Interpolation code lines begin in
 * a code frame, so genuine comments there stay candidates.
 */
interface TemplateScanState {
  readonly text: string
  position: number
  currentLine: number
  regexAllowed: boolean
  /** Per open `(`: whether it is a control head, so the `)` may be followed by a statement (a regex). */
  readonly controlParens: boolean[]
  /** Per open `{` outside an interpolation: whether it opened a block, so its `}` may be followed by a regex. */
  readonly braceIsBlock: boolean[]
  /** Set by a `class` keyword token; the next `{` it introduces is a class body, a block. */
  classHead: boolean
  readonly frameStack: ScanFrame[]
  readonly literalLineReasons: Map<number, RejectReason>
}

/** Keywords whose parenthesized head is followed by a statement, so a `/` after the `)` starts a regex. */
const CONTROL_KEYWORDS = new Set(["if", "while", "for", "with", "switch", "catch"])

/** Whether the `(` at `position` opens the head of a control statement (`if (...)`, `for (...)`). */
function opensControlParen(text: string, position: number): boolean {
  let end = position
  while (end > 0 && /\s/.test(text[end - 1]!)) end--
  let start = end
  while (start > 0 && /[A-Za-z]/.test(text[start - 1]!)) start--
  return CONTROL_KEYWORDS.has(text.slice(start, end))
}

/** Words after which an opening `{` starts a statement block, never an object literal. */
const BLOCK_PREFIX_KEYWORDS = new Set(["else", "do", "try", "finally", "catch"])

/**
 * Whether the `{` at `position` opens a statement block. A `)` or `;` before it, or a `=>`, can
 * only be followed by a block in valid JS; `else`/`do`/`try`/`finally`/`catch` say so outright. Anywhere
 * else (`= {`, `( {`, `, {`, `: {`, `return {`) it is an object or expression, whose closing `}`
 * ends an operand: a `/` after it is division, not a regex.
 */
function opensBlockBrace(state: TemplateScanState): boolean {
  const text = state.text
  let end = state.position
  while (end > 0 && /\s/.test(text[end - 1]!)) end--
  if (end === 0) return true
  const previous = text[end - 1]!
  if (previous === ")" || previous === ";" || previous === "}" || previous === "{") return true
  if (previous === ">") {
    let beforeArrow = end - 2
    while (beforeArrow >= 0 && /\s/.test(text[beforeArrow]!)) beforeArrow--
    if (beforeArrow >= 0 && text[beforeArrow] === "=") return true
  }
  let start = end
  while (start > 0 && /[A-Za-z]/.test(text[start - 1]!)) start--
  return BLOCK_PREFIX_KEYWORDS.has(text.slice(start, end))
}

const pushFrame = (state: TemplateScanState, kind: ScanFrameKind, isInterpolation = false): void => {
  state.frameStack.push({ kind, braceDepth: 0, isInterpolation, inCharacterClass: false })
}

const topFrame = (state: TemplateScanState): ScanFrame => state.frameStack[state.frameStack.length - 1]!

const finishLine = (state: TemplateScanState, newlineWasEscaped: boolean): void => {
  state.currentLine++
  if (!newlineWasEscaped) {
    while (state.frameStack.length > 1) {
      const frameKind = topFrame(state).kind
      if (
        frameKind === "single-quote" ||
        frameKind === "double-quote" ||
        frameKind === "regex" ||
        frameKind === "line-comment"
      ) {
        state.frameStack.pop()
      } else {
        break
      }
    }
  }
  const literalReason = LITERAL_REJECT_REASONS[topFrame(state).kind]
  if (literalReason) state.literalLineReasons.set(state.currentLine, literalReason)
}

const skipEscapedCharacter = (state: TemplateScanState): void => {
  state.position++
  if (state.text[state.position] === "\r" && state.text[state.position + 1] === "\n") state.position++
  if (state.text[state.position] === "\n") finishLine(state, true)
}

const advanceLiteralFrame = (state: TemplateScanState, frame: ScanFrame, character: string): void => {
  switch (frame.kind) {
    case "template":
      if (character === "\\") {
        skipEscapedCharacter(state)
      } else if (character === "`") {
        state.frameStack.pop()
        state.regexAllowed = false
      } else if (character === "$" && state.text[state.position + 1] === "{") {
        pushFrame(state, "code", true)
        state.position++
        state.regexAllowed = true
      }
      break
    case "single-quote":
    case "double-quote": {
      const closingQuote = frame.kind === "single-quote" ? "'" : '"'
      if (character === "\\") {
        skipEscapedCharacter(state)
      } else if (character === closingQuote) {
        state.frameStack.pop()
        state.regexAllowed = false
      }
      break
    }
    case "regex":
      if (character === "\\") {
        skipEscapedCharacter(state)
      } else if (character === "[") {
        frame.inCharacterClass = true
      } else if (character === "]") {
        frame.inCharacterClass = false
      } else if (character === "/" && !frame.inCharacterClass) {
        state.frameStack.pop()
        state.regexAllowed = false
      }
      break
    case "line-comment":
      break
    case "block-comment":
      if (character === "*" && state.text[state.position + 1] === "/") {
        state.frameStack.pop()
        state.position++
      }
      break
  }
}

const advanceCodeFrame = (state: TemplateScanState, frame: ScanFrame, character: string): void => {
  if (IDENTIFIER_PART.test(character)) {
    // Words and numbers are consumed whole so the regex decision sees the completed token.
    let endPosition = state.position + 1
    while (endPosition < state.text.length && IDENTIFIER_PART.test(state.text[endPosition]!)) endPosition++
    const word = state.text.slice(state.position, endPosition)
    state.regexAllowed = REGEX_PREFIX_KEYWORDS.has(word)
    // A `class` keyword (not a `.class` property) introduces a class body, whose `{` is a block
    // even though it follows the class name: `class Foo {` would otherwise read as an object.
    if (word === "class" && state.text[state.position - 1] !== ".") state.classHead = true
    state.position = endPosition - 1
  } else if (character === "'") {
    pushFrame(state, "single-quote")
  } else if (character === '"') {
    pushFrame(state, "double-quote")
  } else if (character === "`") {
    pushFrame(state, "template")
  } else if (character === "/") {
    const nextCharacter = state.text[state.position + 1]
    if (nextCharacter === "/") {
      pushFrame(state, "line-comment")
      state.position++
    } else if (nextCharacter === "*") {
      pushFrame(state, "block-comment")
      state.position++
    } else if (state.regexAllowed) {
      pushFrame(state, "regex")
    } else {
      state.regexAllowed = true
    }
  } else if (character === "{") {
    if (frame.isInterpolation) {
      frame.braceDepth++
    } else {
      state.braceIsBlock.push(state.classHead || opensBlockBrace(state))
    }
    state.classHead = false
    state.regexAllowed = true
  } else if (character === "}") {
    if (frame.isInterpolation && frame.braceDepth === 0) {
      state.frameStack.pop()
      state.regexAllowed = false
    } else if (frame.isInterpolation) {
      frame.braceDepth--
      state.regexAllowed = false
    } else {
      // A block's `}` ends a statement, where `/` may start a regex; an object's `}` ends an
      // operand, where it is division. Reading a regex after a block as division let a backtick
      // inside it open a template frame that swallowed every following line's marker.
      state.regexAllowed = state.braceIsBlock.pop() === true
      state.classHead = false
    }
  } else if (character === "(") {
    state.controlParens.push(opensControlParen(state.text, state.position))
    state.regexAllowed = true
  } else if (character === ")") {
    // A control head (`if (x)`) is followed by a statement, where `/` is a regex; any other
    // `)` ends an operand, where `/` is division. Reading a regex as division opened a
    // template frame on a backtick inside it and swallowed every following line.
    state.regexAllowed = state.controlParens.pop() === true
    state.classHead = false
  } else if (character === "]") {
    state.regexAllowed = false
  } else if (character === "!") {
    // `!` is prefix logical not or postfix non-null assertion: neither changes which token
    // precedes it, so keep the decision. `value! / 2` is division; `!/re/.test(x)` is a regex.
  } else if ((character === "+" || character === "-") && state.text[state.position + 1] === character) {
    // `x++`/`x--` ends an operand, where `/` is division; `++x`/`--x` still expects one, where
    // it may be a regex. regexAllowed already says which, so consume the pair unchanged. Read
    // as a regex, `n++ / 2; const t = `a/b`` closed at the slash inside the template and the
    // closing backtick opened a template frame that swallowed every following line.
    state.position++
  } else if (character !== " " && character !== "\t" && character !== "\r") {
    state.regexAllowed = true
  }
}

function literalLineReasons(text: string): ReadonlyMap<number, RejectReason> {
  const state: TemplateScanState = {
    text,
    position: 0,
    currentLine: 1,
    regexAllowed: true,
    controlParens: [],
    braceIsBlock: [],
    classHead: false,
    frameStack: [{ kind: "code", braceDepth: 0, isInterpolation: false, inCharacterClass: false }],
    literalLineReasons: new Map<number, RejectReason>(),
  }
  while (state.position < text.length) {
    const character = text[state.position]!
    if (character === "\n") {
      finishLine(state, false)
      state.position++
      continue
    }
    const frame = topFrame(state)
    if (frame.kind === "code") advanceCodeFrame(state, frame, character)
    else advanceLiteralFrame(state, frame, character)
    state.position++
  }
  return state.literalLineReasons
}

/**
 * Pure classification over collected text. Counts every word-boundary marker match in every
 * supplied file as `beforeCount`, ahead of the path exclusion; only lines with a usable payload
 * in a tracked source/config/doc file become candidates. Rejected matches are returned with a
 * reason so the audit can explain the delta.
 */
export function classifyTodoCandidates(files: readonly ScannedTextFile[]): TodoTriageResult {
  const candidates: TodoCandidate[] = []
  const rejected: RejectedMarker[] = []
  let beforeCount = 0

  for (const file of files) {
    const lines = file.text.split(/\r?\n/)
    // Count raw markers before the exclusion filter: `beforeCount` describes what was collected,
    // not what survived. Counting here keeps excluded paths out of the candidate list only.
    for (const line of lines) {
      const matches = line.match(MARKER)
      if (matches) beforeCount += matches.length
    }
    if (isExcludedPath(file.path)) continue
    const literalReasons = isTemplateLiteralPath(file.path) ? literalLineReasons(file.text) : new Map<number, RejectReason>()
    lines.forEach((line, index) => {
      const match = PAYLOAD.exec(line)
      if (!match) return
      const marker = match[1] as TodoMarker
      const payload = (match[2] ?? "").trim()
      const lineNumber = index + 1
      const reject = (reason: RejectReason) => rejected.push({ path: file.path, line: lineNumber, reason })

      // Raw literal content is string data for another project, not a comment here.
      const literalReason = literalReasons.get(lineNumber)
      if (literalReason) {
        reject(literalReason)
        return
      }
      // Workstream labels are Roman numerals, often on a line that names a workstream. They
      // are history, not work to do.
      if (/\bworkstreams?\b/i.test(line) || ROMAN_LABEL.test(payload)) {
        reject("workstream-label")
        return
      }
      // A one-word label or a hash is not an actionable task.
      if (payload.length < 8 || payload.split(/\s+/).length < 2 || LONG_HASH.test(payload)) {
        reject("no-payload")
        return
      }
      candidates.push({
        id: `todo-${normalizeDedupeKey(file.path)}-${lineNumber}`,
        marker,
        path: file.path,
        line: lineNumber,
        payload,
      })
    })
  }

  return { beforeCount, afterCount: candidates.length, candidates, rejected }
}

/**
 * Collect tracked, text-shaped files from a git working tree. Binary files (NUL bytes) and
 * unreadable paths are skipped. Marker-shaped paths such as `mktemp` templates are handled by
 * the classifier, not here, so the audit keeps an honest before-count.
 *
 * A skipped unreadable tracked file surfaces through `onError` first, wrapped with its tracked
 * path (a bare fs error need not name the file): silently, an unreadable or deleted tracked file
 * reads as "no markers", so the audit and backlog harvest undercount with no trace. Unlike a
 * journal/config read, there is no silent
 * missing case here — every path came from `git ls-files`, so a missing one is a worktree anomaly
 * worth reporting. A throwing `onError` hook is fenced off, mirroring the store's error hook.
 */
export function collectTrackedTextFiles(
  root: string,
  onError?: (error: unknown) => void,
): readonly ScannedTextFile[] {
  // Outside a git checkout the listing dies with a raw fatal (inherited stderr, then
  // again inside the thrown message); name the failed step instead. stdio is piped
  // so the child's stderr cannot leak either — callers render this as one line.
  let raw: string
  try {
    raw = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch {
    throw new Error("git ls-files failed")
  }
  const files: ScannedTextFile[] = []
  for (const tracked of raw.split("\0")) {
    if (!tracked) continue
    const path = tracked.replace(/\\/g, "/").replace(/^\.\//, "")
    if (isExcludedPath(path)) continue
    const full = join(root, tracked)
    // A tracked path can be a symlink out of the repository (a host secret, /etc): its target is
    // not project source, so it is never read. In-root links still resolve and are scanned.
    if (!resolvesInsideRoot(root, full)) continue
    let bytes: Buffer
    try {
      bytes = readFileSync(full)
    } catch (error) {
      try {
        onError?.(
          new Error(
            `failed to read tracked file ${path}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          ),
        )
      } catch {
        // A throwing error hook must not break the collect.
      }
      continue
    }
    if (bytes.includes(0)) continue
    files.push({ path, text: bytes.toString("utf8") })
  }
  return files
}

/** Convenience for the audit script: collect then classify. */
export function triageTrackedFiles(
  root: string,
  onError?: (error: unknown) => void,
): TodoTriageResult {
  return classifyTodoCandidates(collectTrackedTextFiles(root, onError))
}

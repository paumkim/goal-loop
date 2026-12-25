/**
 * Host-side REA permissions. The flow prompt describes the same static surface, but this module is
 * the boundary that actually admits a tool call. Keep shell parsing deliberately narrow: a command
 * is data only when it is exactly one of the commands below.
 */
import { lstatSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path"
import { isRecord } from "../../core/foundation/record.ts"
import type { WorkFlow } from "./work-flow.ts"
import { workFlowKey } from "./work-flow-report.ts"
import { reaTargetRoot } from "./flows/rea/target.ts"

/** `goal_reset_context` rides along: the first REA turn orders the same cold reset as every flow. */
export const REA_GENERATE_TOOL_NAMES = ["read", "grep", "glob", "shell", "bash", "goal_reset_context"] as const
const generateTools: ReadonlySet<string> = new Set(REA_GENERATE_TOOL_NAMES)
const staticInspectCommands: ReadonlySet<string> = new Set([
  "inspect-go-binary",
  "inspect-rust-binary",
  "inspect-managed-artifact",
  "inspect-managed-members",
  "inspect-pe-resources",
  "inspect-analysis-view",
  "inspect-evidence-bundle",
])

export type ReaPermissionResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string }

const allowed = (): ReaPermissionResult => ({ allowed: true })
const denied = (reason: string): ReaPermissionResult => ({ allowed: false, reason })

/** Recognize both the targetless singleton and target-bound flows by durable identity or target metadata. */
export const isReaFlow = (flow: WorkFlow | undefined): boolean => {
  if (!flow) return false
  const key = workFlowKey(flow)
  return key === "rea" || key?.startsWith("rea:") === true || reaTargetRoot(flow) !== undefined
}

/** Generate may retain shell tools; execute.before is what admits their individual commands. */
export const isReaGenerateTool = (name: string): boolean => generateTools.has(name)

function contained(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

/** Resolve the nearest existing ancestor without treating a dangling symlink as a safe path. */
function canonicalPath(path: string): string | undefined {
  const absolute = resolve(path)
  const missing: string[] = []
  let cursor = absolute
  try {
    for (;;) {
      try {
        lstatSync(cursor)
        break
      } catch (error) {
        if (!isRecord(error) || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) return undefined
        const parent = dirname(cursor)
        if (parent === cursor) return undefined
        missing.unshift(basename(cursor))
        cursor = parent
      }
    }
    return join(realpathSync(cursor), ...missing)
  } catch {
    return undefined
  }
}

function targetPathPermission(candidate: string, projectRoot: string, targetRoot: string): ReaPermissionResult {
  const root = resolve(projectRoot)
  const target = resolve(root, targetRoot)
  if (!isAbsolute(targetRoot) && !win32.isAbsolute(targetRoot) && !contained(root, target)) {
    return denied("REA target escapes the session project root")
  }
  const canonicalRoot = canonicalPath(root)
  const canonicalTarget = canonicalPath(target)
  const canonicalCandidate = canonicalPath(candidate)
  // Target mode requires canonical proof, unlike the legacy virtual-root compatibility path.
  // Canonical comparisons also keep a symlinked session root and its canonical target aligned.
  if (canonicalRoot === undefined || canonicalTarget === undefined || canonicalCandidate === undefined) {
    return denied("REA target path could not be canonicalized")
  }
  if (!contained(canonicalRoot, canonicalTarget) || !contained(canonicalTarget, canonicalCandidate)) {
    return denied("path escapes the REA target root through a symlink")
  }
  return allowed()
}

function relativePathPermission(path: unknown, projectRoot: string, targetRoot?: string): ReaPermissionResult {
  if (typeof path !== "string" || path.length === 0 || path.includes("\0")) return denied("expected a non-empty relative path")
  if (path.includes("\\") || isAbsolute(path) || win32.isAbsolute(path) || path.startsWith("~") || path.startsWith("-")) {
    return denied("absolute, option-like, and escaping paths are not allowed")
  }
  // The command grammar is intentionally ASCII and unquoted. Besides rejecting shell syntax, this
  // prevents a path from hiding an option, URL, or second command in whitespace or quoting.
  if (!/^[A-Za-z0-9._/@+-]+$/.test(path)) return denied("path contains unsupported characters")
  if (path.split("/").includes("..")) return denied("escaping paths are not allowed")
  const root = resolve(projectRoot)
  const candidate = resolve(root, path)
  if (!contained(root, candidate)) return denied("path escapes the session project root")
  // Lexical containment is not enough when a project subdirectory is a symlink. If the root does
  // not exist yet, retain the lexical check for callers using a virtual project root.
  const canonicalRoot = canonicalPath(root)
  if (canonicalRoot !== undefined) {
    const canonicalCandidate = canonicalPath(candidate)
    if (canonicalCandidate === undefined || !contained(canonicalRoot, canonicalCandidate)) {
      return denied("path escapes the session project root through a symlink")
    }
  }
  if (targetRoot !== undefined) {
    const targetPermission = targetPathPermission(candidate, projectRoot, targetRoot)
    if (!targetPermission.allowed) return targetPermission
  }
  return allowed()
}

const has = (input: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(input, key)
const onlyKeys = (input: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(input).every((key) => keys.includes(key))
const validCount = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
const validBoolean = (value: unknown): boolean => typeof value === "boolean"

const MAX_BRACE_ALTERNATIVES = 32
const MAX_BRACE_STEPS = 128
const MAX_BRACE_DEPTH = 8

function findOpeningBrace(pattern: string): number {
  let inClass = false
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === "[" && !inClass) {
      inClass = true
      continue
    }
    if (char === "]" && inClass) {
      inClass = false
      continue
    }
    if (char === "{" && !inClass) return index
  }
  return -1
}

function matchingBrace(pattern: string, open: number): number {
  let depth = 0
  let inClass = false
  for (let index = open; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === "[" && !inClass) {
      inClass = true
      continue
    }
    if (char === "]" && inClass) {
      inClass = false
      continue
    }
    if (inClass) continue
    if (char === "{") depth += 1
    if (char === "}") {
      depth -= 1
      if (depth === 0) return index
      if (depth < 0) return -1
    }
  }
  return -1
}

function splitBraceAlternatives(inner: string): string[] | undefined {
  const alternatives: string[] = []
  let start = 0
  let depth = 0
  let inClass = false
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index]
    if (char === "[" && !inClass) {
      inClass = true
      continue
    }
    if (char === "]" && inClass) {
      inClass = false
      continue
    }
    if (inClass) continue
    if (char === "{") depth += 1
    if (char === "}") {
      if (depth === 0) return undefined
      depth -= 1
    }
    if (char === "," && depth === 0) {
      alternatives.push(inner.slice(start, index))
      start = index + 1
    }
  }
  if (depth !== 0) return undefined
  alternatives.push(inner.slice(start))
  return alternatives.every((alternative) => alternative.length > 0) ? alternatives : undefined
}

/** Expand only bounded brace groups; every resulting alternative is checked independently. */
function expandBraces(pattern: string, depth = 0, budget = { steps: 0 }): string[] | undefined {
  budget.steps += 1
  if (depth > MAX_BRACE_DEPTH || budget.steps > MAX_BRACE_STEPS) return undefined
  const open = findOpeningBrace(pattern)
  if (open === -1) return [pattern]
  const close = matchingBrace(pattern, open)
  if (close === -1) return undefined
  const alternatives = splitBraceAlternatives(pattern.slice(open + 1, close))
  if (!alternatives) return undefined
  const expanded: string[] = []
  for (const alternative of alternatives) {
    const replaced = `${pattern.slice(0, open)}${alternative}${pattern.slice(close + 1)}`
    const nested = expandBraces(replaced, depth + 1, budget)
    if (!nested) return undefined
    for (const value of nested) {
      expanded.push(value)
      if (expanded.length > MAX_BRACE_ALTERNATIVES) return undefined
    }
  }
  return expanded
}

function searchPatternAlternativePermission(pattern: string, searchRoot: string, projectRoot: string, targetRoot?: string): ReaPermissionResult {
  if (isAbsolute(pattern) || win32.isAbsolute(pattern) || pattern.startsWith("~") || pattern.startsWith("-") || /(?:^|\/)[A-Za-z]:/.test(pattern) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(pattern)) {
    return denied("absolute or escaping search patterns are not allowed")
  }
  if (pattern.split("/").includes("..")) return denied("search pattern traversal is not allowed")
  // Check the literal prefix as well as the explicit search path. This catches a symlinked
  // directory named by a pattern without rejecting glob metacharacters themselves.
  const globStart = pattern.search(/[*?[\]{}()]/)
  const staticPrefix = globStart === -1 ? pattern : pattern.slice(0, globStart)
  const root = resolve(searchRoot)
  const candidate = resolve(root, staticPrefix)
  if (!contained(root, candidate)) return denied("search pattern escapes the session project root")
  const canonicalRoot = canonicalPath(root)
  if (canonicalRoot !== undefined) {
    const canonicalCandidate = canonicalPath(candidate)
    if (canonicalCandidate === undefined || !contained(canonicalRoot, canonicalCandidate)) {
      return denied("search pattern escapes the session project root through a symlink")
    }
  }
  if (targetRoot !== undefined) {
    const targetPermission = targetPathPermission(candidate, projectRoot, targetRoot)
    if (!targetPermission.allowed) return targetPermission
  }
  return allowed()
}

/** Search patterns are relative glob filters, not shell commands; retain glob metacharacters. */
function searchPatternPermission(pattern: unknown, searchRoot: string, projectRoot: string, targetRoot?: string): ReaPermissionResult {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern !== pattern.trim() || pattern.includes("\0") || pattern.includes("\\") || /[\x00-\x1F\x7F]/.test(pattern) || pattern.includes("%")) {
    return denied("invalid or encoded search pattern")
  }
  const alternatives = expandBraces(pattern)
  if (!alternatives) return denied("invalid or unbounded brace expansion")
  for (const alternative of alternatives) {
    const permission = searchPatternAlternativePermission(alternative, searchRoot, projectRoot, targetRoot)
    if (!permission.allowed) return permission
  }
  return allowed()
}

function localToolPermission(tool: string, input: unknown, projectRoot: string, targetRoot?: string): ReaPermissionResult {
  if (!isRecord(input)) return denied("expected an object input")
  if (tool === "read") {
    if (!onlyKeys(input, ["filePath", "path", "offset", "limit"])) return denied("unknown read input shape")
    const pathKeys = ["filePath", "path"].filter((key) => has(input, key))
    if (pathKeys.length !== 1) return denied("read requires exactly one file path")
    for (const key of ["offset", "limit"]) {
      if (has(input, key) && !validCount(input[key])) return denied(`invalid read ${key}`)
    }
    return relativePathPermission(input[pathKeys[0]!], projectRoot, targetRoot)
  }
  if (tool === "grep") {
    if (!onlyKeys(input, ["pattern", "path", "include", "exclude", "literal", "caseSensitive", "limit"]) || typeof input.pattern !== "string") {
      return denied("unknown grep input shape")
    }
    if (!has(input, "path")) return denied("grep requires an explicit project-relative path")
    if (typeof input.path !== "string") return denied("expected a project-relative path")
    const pathPermission = relativePathPermission(input.path, projectRoot, targetRoot)
    if (!pathPermission.allowed) return pathPermission
    const searchRoot = resolve(projectRoot, input.path)
    for (const key of ["include", "exclude"]) {
      if (!has(input, key)) continue
      if (typeof input[key] !== "string") return denied(`invalid grep ${key}`)
      const patternPermission = searchPatternPermission(input[key], searchRoot, projectRoot, targetRoot)
      if (!patternPermission.allowed) return patternPermission
    }
    for (const key of ["literal", "caseSensitive"]) {
      if (has(input, key) && !validBoolean(input[key])) return denied(`invalid grep ${key}`)
    }
    if (has(input, "limit") && !validCount(input.limit)) return denied("invalid grep limit")
    return allowed()
  }
  if (tool === "glob") {
    if (!onlyKeys(input, ["pattern", "path", "hidden", "limit"]) || typeof input.pattern !== "string") return denied("unknown glob input shape")
    if (!has(input, "path")) return denied("glob requires an explicit project-relative path")
    if (typeof input.path !== "string") return denied("expected a project-relative path")
    const pathPermission = relativePathPermission(input.path, projectRoot, targetRoot)
    if (!pathPermission.allowed) return pathPermission
    const searchRoot = resolve(projectRoot, input.path)
    const patternPermission = searchPatternPermission(input.pattern, searchRoot, projectRoot, targetRoot)
    if (!patternPermission.allowed) return patternPermission
    if (has(input, "hidden") && !validBoolean(input.hidden)) return denied("invalid glob hidden")
    if (has(input, "limit") && !validCount(input.limit)) return denied("invalid glob limit")
    return allowed()
  }
  return denied(`tool ${tool} is not allowed`)
}

function shellPermission(input: unknown, projectRoot: string, targetRoot?: string): ReaPermissionResult {
  if (!isRecord(input) || !onlyKeys(input, ["command", "workdir", "timeout"]) || typeof input.command !== "string") {
    return denied("unknown shell input shape")
  }
  if (has(input, "workdir")) {
    const workdir = relativePathPermission(input.workdir, projectRoot, targetRoot)
    if (!workdir.allowed) return workdir
  }
  if (has(input, "timeout") && !validCount(input.timeout)) return denied("invalid shell timeout")
  const command = input.command
  // No quoting, substitution, redirection, separators, newlines, or glob expansion are accepted.
  // Surrounding whitespace is rejected too, so a trailing newline cannot be trimmed into an allow.
  if (command.length === 0 || command !== command.trim() || !/^[A-Za-z0-9_./@+,\- ]+$/.test(command)) {
    return denied("shell metacharacters or unsupported characters are not allowed")
  }
  const rawTokens = command.split(/ +/)
  // The bundled `goal-loop rea …` and an external `rea …` are the same command surface.
  const tokens = rawTokens[0] === "goal-loop" && rawTokens[1] === "rea" ? rawTokens.slice(1) : rawTokens
  if (tokens[0] !== "rea") return denied("only rea commands are allowed")
  if (tokens.length === 3 && (tokens[1] === "capabilities" || tokens[1] === "providers") && tokens[2] === "--json") {
    if (targetRoot !== undefined && !has(input, "workdir")) return denied("target mode requires an explicit in-target workdir")
    return allowed()
  }
  if (tokens.length === 4 && staticInspectCommands.has(tokens[1]!) && tokens[3] === "--json") {
    return relativePathPermission(tokens[2], projectRoot, targetRoot)
  }
  return denied("command is not in the static REA allowlist")
}

/** Evaluate one host tool call against the REA static allowlist. Unknown shapes fail closed. */
export function checkReaToolPermission(tool: string, input: unknown, projectRoot: string, targetRoot?: string): ReaPermissionResult {
  try {
    if (targetRoot !== undefined && (typeof targetRoot !== "string" || targetRoot.trim().length === 0)) {
      return denied("REA target root must be a non-empty path")
    }
    if (tool === "goal_reset_context") return allowed()
    if (tool === "shell" || tool === "bash") return shellPermission(input, projectRoot, targetRoot)
    if (tool === "read" || tool === "grep" || tool === "glob") return localToolPermission(tool, input, projectRoot, targetRoot)
    return denied(`tool ${tool} is not allowed`)
  } catch {
    return denied("invalid tool input")
  }
}

export const isReaToolAllowed = (tool: string, input: unknown, projectRoot: string, targetRoot?: string): boolean =>
  checkReaToolPermission(tool, input, projectRoot, targetRoot).allowed

export function assertReaToolAllowed(tool: string, input: unknown, projectRoot: string, targetRoot?: string): void {
  const permission = checkReaToolPermission(tool, input, projectRoot, targetRoot)
  if (!permission.allowed) throw new Error(`REA permission denied: ${permission.reason}`)
}

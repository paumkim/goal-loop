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

export const REA_GENERATE_TOOL_NAMES = ["read", "grep", "glob", "shell", "bash"] as const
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

/** Use the durable flow identity, not object identity or prompt wording, to recognize REA. */
export const isReaFlow = (flow: WorkFlow | undefined): boolean => flow !== undefined && flow !== null && workFlowKey(flow) === "rea"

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

function relativePathPermission(path: unknown, projectRoot: string): ReaPermissionResult {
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
  return allowed()
}

const has = (input: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(input, key)
const onlyKeys = (input: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(input).every((key) => keys.includes(key))
const validCount = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
const validBoolean = (value: unknown): boolean => typeof value === "boolean"

/** Search patterns are relative glob filters, not shell commands; retain glob metacharacters. */
function searchPatternPermission(pattern: unknown, searchRoot: string): ReaPermissionResult {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern !== pattern.trim() || pattern.includes("\0") || pattern.includes("\\") || /[\x00-\x1F\x7F]/.test(pattern) || pattern.includes("%")) {
    return denied("invalid or encoded search pattern")
  }
  if (isAbsolute(pattern) || win32.isAbsolute(pattern) || pattern.startsWith("~") || pattern.startsWith("-") || /(?:^|\/)[A-Za-z]:/.test(pattern) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(pattern)) {
    return denied("absolute or escaping search patterns are not allowed")
  }
  if (pattern.split("/").includes("..")) return denied("search pattern traversal is not allowed")
  // Check the literal prefix as well as the explicit search path. This catches a symlinked
  // directory named by a pattern without rejecting glob metacharacters themselves.
  const globStart = pattern.search(/[*?[\]{}()]/)
  const staticPrefix = globStart === -1 ? pattern : pattern.slice(0, globStart)
  if (staticPrefix.length === 0) return allowed()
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
  return allowed()
}

function localToolPermission(tool: string, input: unknown, projectRoot: string): ReaPermissionResult {
  if (!isRecord(input)) return denied("expected an object input")
  if (tool === "read") {
    if (!onlyKeys(input, ["filePath", "path", "offset", "limit"])) return denied("unknown read input shape")
    const pathKeys = ["filePath", "path"].filter((key) => has(input, key))
    if (pathKeys.length !== 1) return denied("read requires exactly one file path")
    for (const key of ["offset", "limit"]) {
      if (has(input, key) && !validCount(input[key])) return denied(`invalid read ${key}`)
    }
    return relativePathPermission(input[pathKeys[0]!], projectRoot)
  }
  if (tool === "grep") {
    if (!onlyKeys(input, ["pattern", "path", "include", "exclude", "literal", "caseSensitive", "limit"]) || typeof input.pattern !== "string") {
      return denied("unknown grep input shape")
    }
    if (!has(input, "path")) return denied("grep requires an explicit project-relative path")
    if (typeof input.path !== "string") return denied("expected a project-relative path")
    const pathPermission = relativePathPermission(input.path, projectRoot)
    if (!pathPermission.allowed) return pathPermission
    const searchRoot = resolve(projectRoot, input.path)
    for (const key of ["include", "exclude"]) {
      if (!has(input, key)) continue
      if (typeof input[key] !== "string") return denied(`invalid grep ${key}`)
      const patternPermission = searchPatternPermission(input[key], searchRoot)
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
    const pathPermission = relativePathPermission(input.path, projectRoot)
    if (!pathPermission.allowed) return pathPermission
    const searchRoot = resolve(projectRoot, input.path)
    const patternPermission = searchPatternPermission(input.pattern, searchRoot)
    if (!patternPermission.allowed) return patternPermission
    if (has(input, "hidden") && !validBoolean(input.hidden)) return denied("invalid glob hidden")
    if (has(input, "limit") && !validCount(input.limit)) return denied("invalid glob limit")
    return allowed()
  }
  return denied(`tool ${tool} is not allowed`)
}

function shellPermission(input: unknown, projectRoot: string): ReaPermissionResult {
  if (!isRecord(input) || !onlyKeys(input, ["command", "workdir", "timeout"]) || typeof input.command !== "string") {
    return denied("unknown shell input shape")
  }
  if (has(input, "workdir")) {
    const workdir = relativePathPermission(input.workdir, projectRoot)
    if (!workdir.allowed) return workdir
  }
  if (has(input, "timeout") && !validCount(input.timeout)) return denied("invalid shell timeout")
  const command = input.command
  // No quoting, substitution, redirection, separators, newlines, or glob expansion are accepted.
  // Surrounding whitespace is rejected too, so a trailing newline cannot be trimmed into an allow.
  if (command.length === 0 || command !== command.trim() || !/^[A-Za-z0-9_./@+,\- ]+$/.test(command)) {
    return denied("shell metacharacters or unsupported characters are not allowed")
  }
  const tokens = command.split(/ +/)
  if (tokens[0] !== "rea") return denied("only rea commands are allowed")
  if (tokens.length === 3 && (tokens[1] === "capabilities" || tokens[1] === "providers") && tokens[2] === "--json") return allowed()
  if (tokens.length === 4 && staticInspectCommands.has(tokens[1]!) && tokens[3] === "--json") {
    return relativePathPermission(tokens[2], projectRoot)
  }
  return denied("command is not in the static REA allowlist")
}

/** Evaluate one host tool call against the REA static allowlist. Unknown shapes fail closed. */
export function checkReaToolPermission(tool: string, input: unknown, projectRoot: string): ReaPermissionResult {
  try {
    if (tool === "shell" || tool === "bash") return shellPermission(input, projectRoot)
    if (tool === "read" || tool === "grep" || tool === "glob") return localToolPermission(tool, input, projectRoot)
    return denied(`tool ${tool} is not allowed`)
  } catch {
    return denied("invalid tool input")
  }
}

export const isReaToolAllowed = (tool: string, input: unknown, projectRoot: string): boolean =>
  checkReaToolPermission(tool, input, projectRoot).allowed

export function assertReaToolAllowed(tool: string, input: unknown, projectRoot: string): void {
  const permission = checkReaToolPermission(tool, input, projectRoot)
  if (!permission.allowed) throw new Error(`REA permission denied: ${permission.reason}`)
}

/**
 * The session filesystem sandbox: the policy from plugin options, the per-session override stored
 * in session metadata, the containment check tool calls go through, and the composer chip text.
 *
 * Pure data and path logic only, so the guard (server plugin), the `/sandbox` command and the TUI
 * chip all read one implementation. Containment reuses `workspaceContainmentError`: a missing
 * destination resolves from its nearest existing ancestor, so a symlinked parent is accounted for.
 */
import { basename, resolve } from "node:path"
import { isWindowsHost } from "./host-platform.ts"
import { isArray, isRecord } from "./record.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"

export type SandboxMode = "off" | "repo" | "allowlist"

/** Resolved plugin-option policy: the default mode plus the untrusted-model coupling. */
export interface SandboxPolicy {
  readonly mode: SandboxMode
  /** Extra roots for allowlist mode, as written in the option (relative to the session root). */
  readonly roots: readonly string[]
  /** Providers whose sessions get at least the repo sandbox when no explicit override exists. */
  readonly untrustedProviders: readonly string[]
  /** `provider/id` models with the same coupling, for one dangerous model on a shared provider. */
  readonly untrustedModels: readonly string[]
}

/** The effective per-session state: what the guard enforces and the chip paints. */
export interface SandboxState {
  readonly mode: SandboxMode
  readonly roots: readonly string[]
}

/** Session facts the policy resolves against; metadata is the host's opaque session record. */
export interface SandboxSession {
  readonly root: string
  readonly model?: { readonly providerID: string; readonly id: string } | undefined
  readonly metadata?: unknown
}

/** Where a session override lives in session metadata. Children and forks inherit it from the parent. */
export const SANDBOX_METADATA_KEY = "goal.sandbox"

export const SANDBOX_DEFAULTS: SandboxPolicy = {
  mode: "off",
  roots: [],
  untrustedProviders: [],
  untrustedModels: [],
}

export type SandboxFieldReport = (field: string, expected: string) => void

const MODES: ReadonlySet<string> = new Set(["off", "repo", "allowlist"])

const readMode = (value: unknown): SandboxMode | undefined =>
  typeof value === "string" && MODES.has(value) ? (value as SandboxMode) : undefined

const readStrings = (value: unknown): string[] =>
  (isArray(value) ? value : [value])
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item !== "")

/**
 * The `sandbox` plugin option. A string is the shorthand mode (`"repo"`), an object carries every
 * field, and blank values read as unset. Present-but-invalid values report once and keep the
 * default, like the other options in `resolveConfig`.
 */
export function resolveSandboxPolicy(value: unknown, report: SandboxFieldReport): SandboxPolicy {
  if (value == null) return SANDBOX_DEFAULTS
  if (typeof value === "string") {
    const mode = readMode(value.trim())
    if (mode !== undefined) return { ...SANDBOX_DEFAULTS, mode }
    report("sandbox", '"off", "repo", "allowlist" or an object')
    return SANDBOX_DEFAULTS
  }
  if (!isRecord(value)) {
    report("sandbox", '"off", "repo", "allowlist" or an object')
    return SANDBOX_DEFAULTS
  }
  const mode = readMode(value.mode)
  if (value.mode !== undefined && typeof value.mode === "string" && value.mode.trim() !== "" && mode === undefined) report("sandbox.mode", '"off", "repo" or "allowlist"')
  for (const field of ["roots", "untrustedProviders", "untrustedModels"] as const) {
    const raw = value[field]
    if (raw !== undefined && readStrings(raw).length === 0) report(`sandbox.${field}`, "non-empty strings")
  }
  return {
    mode: mode ?? "off",
    roots: readStrings(value.roots),
    untrustedProviders: readStrings(value.untrustedProviders),
    untrustedModels: readStrings(value.untrustedModels),
  }
}

/** True when this session's model is in the untrusted coupling lists. */
export function isUntrustedModel(policy: SandboxPolicy, model: SandboxSession["model"]): boolean {
  if (!model) return false
  if (policy.untrustedProviders.includes(model.providerID)) return true
  return policy.untrustedModels.includes(`${model.providerID}/${model.id}`)
}

/** The decoded session override; an absent or malformed value is no override at all. */
export function sandboxOverride(metadata: unknown): { mode?: SandboxMode; roots?: readonly string[] } | undefined {
  if (!isRecord(metadata)) return undefined
  const raw = metadata[SANDBOX_METADATA_KEY]
  if (!isRecord(raw)) return undefined
  const mode = readMode(raw.mode)
  const roots = raw.roots === undefined ? undefined : readStrings(raw.roots)
  if (mode === undefined && roots === undefined) return undefined
  return { ...(mode !== undefined ? { mode } : {}), ...(roots !== undefined ? { roots } : {}) }
}

const resolveRoots = (roots: readonly string[], sessionRoot: string): string[] =>
  (roots.length > 0 ? roots : ["."]).map((root) => resolve(sessionRoot, root))

/**
 * The effective state: an explicit session override wins; otherwise the configured mode applies,
 * and an untrusted model gets the repo sandbox even when the default mode is off. Allowlist mode
 * with no roots falls back to the session root, so it can never mean "no restriction".
 */
export function effectiveSandbox(policy: SandboxPolicy, session: SandboxSession): SandboxState {
  const override = sandboxOverride(session.metadata)
  const untrusted = isUntrustedModel(policy, session.model)
  const mode = override?.mode ?? (policy.mode !== "off" ? policy.mode : untrusted ? "repo" : "off")
  if (mode === "off") return { mode, roots: [] }
  if (mode === "repo") return { mode, roots: [session.root] }
  return { mode, roots: resolveRoots(override?.roots ?? policy.roots, session.root) }
}

/**
 * The first target outside every root, or undefined when all are contained. Empty roots contain
 * nothing: a state with no root is a bug, and it fails closed rather than admitting everything.
 */
export function sandboxEscape(roots: readonly string[], targets: readonly string[]): string | undefined {
  for (const target of targets) {
    const contained = roots.some((root) => workspaceContainmentError(root, [target]) === undefined)
    if (!contained) return target
  }
  return undefined
}

/** Fields that carry a filesystem path in the host's tool inputs. */
const PATH_FIELDS = ["filePath", "path", "file", "directory", "workdir", "cwd"] as const
/** Shell tools: their command text can name absolute paths no input field carries. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(["bash", "shell"])
/** Device paths a shell writes to without touching a real file outside the sandbox. */
const SHELL_DEVICES: ReadonlySet<string> = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin"])

/**
 * Absolute path tokens in a shell command: scripts, redirects and `cd` targets, best effort.
 * A drive-letter token is a path only on Windows; on POSIX it is plain argument text that
 * touches nothing, so it is not checked there.
 */
function shellPathTokens(command: string, sessionRoot: string): string[] {
  return command
    .split(/[\s;&|()<>]+/)
    .map((raw) => raw.replace(/^["']|["']$/g, ""))
    .flatMap((token) => {
      if (SHELL_DEVICES.has(token)) return []
      if (token.startsWith("~/")) return [resolve(process.env.HOME ?? sessionRoot, token.slice(2))]
      if (token.startsWith("/")) return [token]
      if (isWindowsHost() && /^[A-Za-z]:[\\/]/.test(token)) return [token]
      return []
    })
}

/**
 * Every path a tool call can touch, resolved against the session root. Relative paths stay inside
 * the root by construction; absolute ones (and absolute tokens in a shell command) are what the
 * guard checks. Shell parsing is deliberately best effort: it catches explicit paths, not a path
 * built at runtime (`$(printf /etc/passwd)`).
 */
export function sandboxTargets(tool: string, input: unknown, sessionRoot: string): string[] {
  if (!isRecord(input)) return []
  const targets = PATH_FIELDS.flatMap((field) => {
    const value = input[field]
    return typeof value === "string" && value.trim() !== "" ? [resolve(sessionRoot, value)] : []
  })
  if (tool === "glob" && typeof input.pattern === "string" && input.pattern.startsWith("/")) targets.push(input.pattern)
  if (SHELL_TOOLS.has(tool) && typeof input.command === "string") {
    targets.push(...shellPathTokens(input.command, sessionRoot).map((token) => resolve(sessionRoot, token)))
  }
  return targets
}

/** The error a denied tool call carries: the model sees it, so it names the roots plainly. */
export function sandboxDenialMessage(tool: string, target: string, roots: readonly string[]): string {
  return `sandbox: ${tool} may not touch ${target}; this session is restricted to ${roots.join(", ")}.`
}

export interface SandboxChip {
  readonly text: string
  readonly warning: boolean
}

/**
 * The composer chip: the active restriction, or a warning when an untrusted model runs with no
 * sandbox. A trusted model with no sandbox paints nothing, so the row stays quiet by default.
 */
export function sandboxChip(state: SandboxState, untrusted: boolean): SandboxChip | undefined {
  if (state.mode === "repo") return { text: "sandbox repo", warning: false }
  if (state.mode === "allowlist") {
    const root = state.roots[0]
    const label = state.roots.length === 1 && root !== undefined ? basename(root) : `${state.roots.length} roots`
    return { text: `sandbox ${label}`, warning: false }
  }
  return untrusted ? { text: "sandbox unlocked", warning: true } : undefined
}

import { parseBool } from "../parse.ts"
import { isArray, isRecord } from "./record.ts"
import { resolveSandboxPolicy, type SandboxPolicy } from "./sandbox.ts"
import type { CommitRequest, ModelRef } from "./types.ts"

/** Resolved plugin options (opencode.json `plugins[].options` plus environment overrides). */
export interface GoalConfig {
  /**
   * Models the work-loop wake may auto-switch to, as `providerID/id`. Empty means the whole live
   * catalog: the rotation may pick any enabled, tool-capable model. A non-empty list restricts
   * only automatic rotation; a model selected by hand always wins.
   */
  readonly workModels: readonly ModelRef[]
  /** Finished work has to be committed. */
  readonly commit: CommitRequest
  /** Per-session filesystem sandbox policy; `mode: "off"` unless configured. */
  readonly sandbox: SandboxPolicy
}

export const DEFAULTS = {
  commitBranch: "dev",
} as const

/**
 * True inside a nested opencode-headless child instance. The headless driver stamps
 * `OPENCODE_HEADLESS_DEPTH` with the child's nesting depth (>=1); top-level runs (e2e,
 * a user-launched server) carry no such marker. A nested worker shares the owner's working
 * directory and plugin storage, so the work trigger must not arm a watcher there. An absent
 * marker is proved top-level; a present-but-unparseable marker (garbage, negative, blank, or
 * non-string) is unknown and reads as nested.
 */
export function isNestedHeadless(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.OPENCODE_HEADLESS_DEPTH
  if (raw === undefined) return false
  if (typeof raw !== "string") return true
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return true
  return Number.parseInt(trimmed, 10) > 0
}

/** Parses `provider/model` or `provider/model#variant`. Model IDs may contain further slashes. */
export function parseModelRef(value: unknown): ModelRef | undefined {
  if (isRecord(value)) {
    const { providerID, id, variant } = value as Record<string, unknown>
    if (typeof providerID === "string" && typeof id === "string" && providerID && id)
      return { providerID, id, ...(typeof variant === "string" && variant ? { variant } : {}) }
    return undefined
  }
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  const hash = trimmed.indexOf("#")
  const path = hash === -1 ? trimmed : trimmed.slice(0, hash)
  const variant = hash === -1 ? "" : trimmed.slice(hash + 1).trim()
  const slash = path.indexOf("/")
  if (slash <= 0 || slash === path.length - 1) return undefined
  return { providerID: path.slice(0, slash), id: path.slice(slash + 1), ...(variant ? { variant } : {}) }
}

/** Fenced invalid-field trace for options/env values (see `resolveConfig`): absent and blank values stay silent (unset), present-but-invalid values report once and keep the same fallback. */
type InvalidFieldReport = (message: string) => void

const reportInvalidField = (report: InvalidFieldReport | undefined, field: string, expected: string): void => {
  try {
    report?.(`goal config option "${field}" has invalid shape: expected ${expected}`)
  } catch {
    // A throwing error hook must not break config resolution.
  }
}

/** Blank means unset for every field reader: `undefined` and empty/whitespace strings never trace and never shadow a valid lower-priority source. */
const isUnsetField = (value: unknown): boolean =>
  value === undefined || (typeof value === "string" && value.trim() === "")

const readBool = (value: unknown, fallback: boolean, field?: string, report?: InvalidFieldReport): boolean => {
  if (typeof value === "boolean") return value
  if (field && !isUnsetField(value)) reportInvalidField(report, field, "a boolean")
  return fallback
}

/** A branch name from layered sources: first valid (non-blank, no whitespace) wins; a present-but-invalid source traces once and falls through. */
const readBranchFrom = (sources: readonly unknown[], fallback: string, field: string, report: InvalidFieldReport): string => {
  let reported = false
  for (const value of sources) {
    if (typeof value === "string") {
      const trimmed = value.trim()
      if (trimmed !== "" && !/\s/.test(trimmed)) return trimmed
    }
    if (!reported && !isUnsetField(value)) {
      reportInvalidField(report, field, "a branch name without whitespace")
      reported = true
    }
  }
  return fallback
}

/** Resolves plugin options (opencode.json `plugins[].options`) with environment overrides. The
 * `workModels` allowlist is option-only (no env override) so the CLI and the plugin always read the
 * same source of truth from the config file. Env overrides:
 * GOAL_LOOP_COMMIT_BRANCH, GOAL_LOOP_REQUIRE_COMMIT, GOAL_LOOP_COORDINATOR.
 */
export function resolveConfig(
  options: Readonly<Record<string, unknown>> = {},
  env: Readonly<Record<string, string | undefined>> = {},
  onError?: (error: unknown) => void,
): GoalConfig {
  // Present-but-invalid options/env values trace through the fenced `onError` hook (once per field) and
  // keep today's fallbacks and sibling salvage; absent and blank values stay silent, and finite values
  // that merely clamp are valid shape. Without a hook the resolution is byte-identical to before.
  const report: InvalidFieldReport = (message) => {
    try {
      onError?.(new Error(message))
    } catch {
      // A throwing error hook must not break config resolution.
    }
  }
  // Work-loop model allowlist: blank entries read as unset; an unparseable entry traces and is
  // dropped. Duplicates are harmless (the wake rotation reduces the list to a key set).
  const workModels: ModelRef[] = []
  for (const item of isArray(options.workModels) ? options.workModels : [options.workModels]) {
    const ref = isUnsetField(item) ? undefined : parseModelRef(item)
    if (ref) workModels.push(ref)
    else if (!isUnsetField(item)) reportInvalidField(report, "workModels", "provider/model strings or {providerID,id} objects")
  }
  return {
    workModels,
    sandbox: resolveSandboxPolicy(options.sandbox, (field, expected) => reportInvalidField(report, field, expected)),
    commit: {
      enabled: envBool(env.GOAL_LOOP_REQUIRE_COMMIT, readBool(options.requireCommit, true, "requireCommit", report), "GOAL_LOOP_REQUIRE_COMMIT", report),
      branch: readBranchFrom([env.GOAL_LOOP_COMMIT_BRANCH, options.commitBranch], DEFAULTS.commitBranch, "commitBranch", report),
      coordinator: parseCoordinatorFrom([env.GOAL_LOOP_COORDINATOR, options.coordinator], report),
    },
  }
}

/** Coordinator option: `"auto"` (default, detect from repo), `true` (force), `false` (off). Layered env-over-options: blank and padded `"auto"` read as unset; a present-but-unrecognized source traces once and falls through. */
function parseCoordinatorFrom(sources: readonly unknown[], report: InvalidFieldReport): "auto" | boolean {
  let reported = false
  for (const value of sources) {
    if (isUnsetField(value) || (typeof value === "string" && value.trim() === "auto")) continue
    const parsed = parseBool(value)
    if (parsed !== undefined) return parsed
    if (!reported) {
      reportInvalidField(report, "coordinator", '"auto", a boolean, or a boolean spelling')
      reported = true
    }
  }
  return "auto"
}

/** An environment flag: "1", "true", "yes" and "on" are true, "0", "false", "no" and "off" are false. Blank reads as unset; a present-but-unrecognized value traces and falls back. */
function envBool(value: string | undefined, fallback: boolean, field?: string, report?: InvalidFieldReport) {
  if (value === undefined || value.trim() === "") return fallback
  const parsed = parseBool(value)
  if (parsed === undefined) {
    if (field) reportInvalidField(report, field, "a boolean spelling")
    return fallback
  }
  return parsed
}

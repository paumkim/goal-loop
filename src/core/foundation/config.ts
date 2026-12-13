import { parseBool } from "../parse.ts"
import { isRecord } from "./record.ts"
import { safeJson } from "../judging/verdict.ts"
import type { CommitRequest, ModelRef, VerifyCheckType, VerifyEvidenceMode } from "./types.ts"
import { VERIFY_CHECK_TYPES } from "./types.ts"
// Canonical unions live in types.ts; re-exported here so existing `from "./config.ts"` imports keep working.
export type { VerifyCheckType, VerifyEvidenceMode } from "./types.ts"

type EvaluatorMode = "auto" | "session" | "independent"

/** A verification command: a shell string (run via `bash -c`) or an argv array (executed directly, no shell). */
export type VerifyCommand = string | readonly string[]

/** Display/store form of a verify command: strings verbatim, argv as its JSON array text. */
export function formatVerifyCommand(command: VerifyCommand): string {
  return typeof command === "string" ? command : JSON.stringify(command)
}

export interface VerifyCheckConfig {
  readonly id: string
  readonly type: VerifyCheckType
  readonly command: VerifyCommand
  readonly timeoutMs?: number
  readonly required?: boolean
  readonly when?: "always" | "broad"
  readonly label?: string
  /** How this required check may be satisfied. Default: command (executed). */
  readonly evidence?: VerifyEvidenceMode
  /** Required literal patterns for fresh scoped transcript/artifact evidence (evidence artifact|either). */
  readonly artifactPatterns?: readonly string[]
}

export interface GoalConfig {
  readonly evaluator: {
    /** `session` reuses the session's model and cached prefix; `independent` uses `model` on a transcript digest. */
    readonly mode: Exclude<EvaluatorMode, "auto">
    readonly model?: ModelRef
    /** True when the judging model is inherited from the parent session at evaluation time instead of pinned via `model`. Set by the `inherit` sentinel in `evaluator.model` / `GOAL_LOOP_MODEL` / `model`. */
    readonly inheritModel: boolean
    readonly maxTranscriptChars: number
    readonly maxOutputTokens: number
    /** Per-generation wall-clock ceiling for auxiliary judge generations (model lookup, transcript read, consensus second vote). `0` (default) is the native OpenCode agent-session flow: wait for the reused evaluator child's terminal event and let only the caller's abort (user interrupt / session teardown) end the wait — the host provider layer owns silence detection (header/chunk timeouts). A positive value is an opt-in hard cap. */
    readonly timeoutMs: number
    /** When set, a `met` verdict is not accepted until this command exits 0 (the verifier, not the transcriber). A string runs via `bash -c`; an argv string array runs directly with no shell (same form as a `verifyChecks` command). Empty disables. Env GOAL_LOOP_VERIFY_COMMAND overrides as a string or a JSON argv array. Backward-compatible single-check alias. */
    readonly verifyCommand: VerifyCommand
    /** Silence window for one verification run, in ms: the command is killed only after this long with no output (the native provider `chunkTimeout` semantics), so total runtime is unbounded while it keeps producing output. `0` disables the window and waits for exit. Env GOAL_LOOP_VERIFY_TIMEOUT_MS. */
    readonly verifyTimeoutMs: number
    /** Profile-aware verification matrix: required command checks run on candidate met verdicts. Legacy `verifyCommand` is synthesized when no explicit checks are provided. */
    readonly verifyChecks: readonly VerifyCheckConfig[]
    /** Verification profile for matrix policy/reporting: "default" or "broad"; anything else traces and resolves to "default". */
    readonly verifyProfile: string
    /** Max concurrent verification-command executions per matrix run (independent checks). Capped 1..8. */
    readonly verifyConcurrency: number
    /** Second-opinion gate: `2` requires the native delegated verdict + an independent-model second vote both rule `met`; any disagreement or second-vote failure fails closed to `not_met` with the disagreement named in the reason. `1` (default) disables. Opt-in per repo; the second vote uses a generation child and can hit the free-tier gate. */
    readonly consensus: 1 | 2
  }
  /** Hard turn cap; 0 disables the cap — the default; set explicitly as a hard safety limit. Conditions can still carry their own natural-language limit. */
  readonly maxTurns: number
  /** Evaluated turns without tool use before pausing; 0 disables — the default. */
  readonly stallTurns: number
  /** First check-in interval for background work; 0 disables idle check-in nudges (automatic retries never stop). */
  readonly checkinMinutes: number
  readonly maxIdleCheckins: number
  /** Maximum consecutive retries before the goal fails. Applies to evaluator failures and transient execution errors. 0 disables (unlimited retries with capped backoff). */
  readonly maxRetries: number
  readonly maxConditionChars: number
  /** Adds a stable system reminder while a goal is live. Costs one prompt-cache miss when toggled. */
  readonly systemReminder: boolean
  /** `/loop` iteration cap; counts completed iterations. */
  readonly maxLoops: number
  /**
   * Models the work-loop wake may auto-switch to, as `providerID/id`. Empty means the whole live
   * catalog: the rotation may pick any enabled, tool-capable model. A non-empty list restricts
   * only automatic rotation; a model selected by hand always wins.
   */
  readonly workModels: readonly ModelRef[]
  /** Durable learning/outcome journal (JSONL): logs what happened and lessons at goal boundaries. */
  readonly learning: {
    readonly enabled: boolean
    /** Path relative to the goal working directory, or absolute. */
    readonly path: string
  }
  /** Plugin self-update behavior. `main` follows the newest stable tag; `dev` follows the latest dev commit. `off` disables checks. */
  readonly update: {
    readonly channel: "main" | "dev"
    readonly mode: "auto" | "off"
  }
  /** Finished work has to be committed before the goal counts as met. */
  readonly commit: CommitRequest
}

export const DEFAULTS = {
  maxTranscriptChars: 20_000,
  maxOutputTokens: 4_096,
  // 0 = native session flow (terminal-event wait, caller abort only); no fixed judge budget by default.
  timeoutMs: 0,
  // Native provider chunkTimeout default: 15 min of silence, not a 10 min wall clock.
  verifyTimeoutMs: 900_000,
  verifyProfile: "default",
  verifyConcurrency: 2,
  consensus: 1,
  maxTurns: 0,
  stallTurns: 0,
  checkinMinutes: 30,
  maxIdleCheckins: 3,
  maxRetries: 3,
  updateChannel: "main",
  updateMode: "auto",
  maxLoops: 5,
  learningPath: ".goal-loop/learnings.jsonl",
  // Effectively unlimited: goals are pasted from the clipboard and can run to whole files, so the default never rejects.
  maxConditionChars: Number.MAX_SAFE_INTEGER,
  commitBranch: "dev",
} as const

/** Busy-state check retries before giving up and evaluating with what we have. Not config-exposed; a failed busy check is a host bug, not a user-tunable scenario. */
export const MAX_BUSY_RETRIES = 5

/**
 * True inside a nested opencode-headless child instance. The headless driver stamps
 * `OPENCODE_HEADLESS_DEPTH` with the child's nesting depth (>=1); top-level runs (e2e,
 * a user-launched server) carry no such marker. A nested worker shares the goal owner's working
 * directory and plugin storage, so arming a goal there would run a second evaluator on the same
 * work — with a different judge prefix and digest — while the goal owner's live judge is already
 * the single verdict authority. An absent marker is proved top-level; a present-but-unparseable
 * marker (garbage, negative, blank, or non-string) is unknown and reads as nested — abstaining
 * from judging is the safe direction, since a second judge on the owner's work is worse than a
 * missed local verdict.
 */
export function isNestedHeadless(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.OPENCODE_HEADLESS_DEPTH
  if (raw === undefined) return false
  if (typeof raw !== "string") return true
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return true
  return Number.parseInt(trimmed, 10) > 0
}

/**
 * Config tokens that mean "use the parent session's current model" instead of a pinned `provider/model`.
 * `inherit` is canonical; the others are accepted aliases so the intent reads naturally in any config style.
 * Matching is trimmed and case-insensitive (see `isInheritModelValue`).
 */
const INHERIT_MODEL_TOKENS = ["inherit", "session", "parent", "current", "active"] as const

/** True for a string that asks the evaluator to inherit the parent session's active model. */
export function isInheritModelValue(value: unknown): boolean {
  if (typeof value !== "string") return false
  const token = value.trim().toLowerCase()
  return (INHERIT_MODEL_TOKENS as readonly string[]).includes(token)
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

/** The finite number a present int field carries (numeric strings count — env vars are strings), or undefined when absent, blank, or invalid. */
const intNumber = (value: unknown): number | undefined => {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

const clampIntValue = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.floor(n)))

/** One int field: a finite value clamps (valid shape, no trace); a present-but-invalid value traces and falls back. */
const readInt = (value: unknown, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER, field?: string, report?: InvalidFieldReport): number => {
  const n = intNumber(value)
  if (n !== undefined) return clampIntValue(n, min, max)
  if (field && !isUnsetField(value)) reportInvalidField(report, field, "a finite number")
  return fallback
}

/**
 * First valid int across layered sources (env over options): an unset source is skipped silently and a
 * present-but-invalid source traces once and falls through, so a typo'd env value cannot shadow a valid
 * configured value by silently resolving to the default.
 */
const readIntFrom = (sources: readonly unknown[], fallback: number, min: number, max: number, field: string, report: InvalidFieldReport): number => {
  let reported = false
  for (const value of sources) {
    const n = intNumber(value)
    if (n !== undefined) return clampIntValue(n, min, max)
    if (!reported && !isUnsetField(value)) {
      reportInvalidField(report, field, "a finite number")
      reported = true
    }
  }
  return fallback
}

const readBool = (value: unknown, fallback: boolean, field?: string, report?: InvalidFieldReport): boolean => {
  if (typeof value === "boolean") return value
  if (field && value !== undefined) reportInvalidField(report, field, "a boolean")
  return fallback
}

/** A free-form string option: trimmed and non-blank wins; blank reads as unset (silent); any other present value traces and falls back. */
const readStr = (value: unknown, fallback: string, field?: string, report?: InvalidFieldReport): string => {
  if (typeof value === "string" && value.trim()) return value.trim()
  if (field && value !== undefined && typeof value !== "string") reportInvalidField(report, field, "a non-empty string")
  return fallback
}

/**
 * First source with a non-empty value — the model-resolution posture. A blank/whitespace env
 * value counts as absent so it cannot shadow a configured value; non-string sources count when
 * not nullish.
 */
const firstNonEmpty = (...sources: unknown[]): unknown =>
  sources.find((v) => (typeof v === "string" ? v.trim() !== "" : v != null))

/** A constrained string option: trimmed; anything outside the allowed set falls back (present-and-non-blank traces, blank reads as unset). */
const readChoice = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, field?: string, report?: InvalidFieldReport): T => readChoiceFrom([value], allowed, fallback, field, report)

/** First valid choice across layered sources: an unset source is skipped silently; a present-but-invalid source traces once and falls through, so a typo'd env value cannot shadow a valid configured value (the `readIntFrom` posture). */
const readChoiceFrom = <T extends string>(sources: readonly unknown[], allowed: readonly T[], fallback: T, field?: string, report?: InvalidFieldReport): T => {
  let reported = false
  for (const value of sources) {
    const trimmed = typeof value === "string" ? value.trim() : ""
    if ((allowed as readonly string[]).includes(trimmed)) return trimmed as T
    if (field && !reported && !isUnsetField(value)) { reportInvalidField(report, field, `one of ${allowed.join(", ")}`); reported = true }
  }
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

/** A nested options section: absent reads as empty (silent); a present non-object (arrays included) traces and reads as empty so its sibling sections still resolve. */
const readSection = (value: unknown, field: string, report: InvalidFieldReport): Record<string, unknown> => {
  if (value === undefined) return {}
  if (isRecord(value)) return value
  reportInvalidField(report, field, "an object")
  return {}
}

export function parseVerifyCommand(value: unknown): VerifyCommand | undefined {
  const text = typeof value === "string" ? value.trim() : undefined
  // Bracket-led text is argv only as a valid JSON string array; other shell text stays verbatim.
  if (text) return text.startsWith("[") ? parseVerifyCommand(safeJson(text)) ?? text : text
  // Argv runs with no shell, elements verbatim; non-empty strings with a usable argv[0].
  if (Array.isArray(value) && value.length > 0 && value[0] !== "" && value.every((x): x is string => typeof x === "string")) return value
  return undefined
}

function parseVerifyChecks(value: unknown, fallbackTimeoutMs: number, report?: InvalidFieldReport): VerifyCheckConfig[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    reportInvalidField(report, "evaluator.verifyChecks", "an array of checks")
    return []
  }
  const out: VerifyCheckConfig[] = []
  // Generated ids must not collide with an explicit id (or another generated id): resolveVerifyChecks
  // dedupes first-wins by id, so a collision silently drops an otherwise-valid required check.
  const usedIds = new Set<string>()
  for (const [index, item] of value.entries()) {
    const field = `evaluator.verifyChecks[${index}]`
    if (!isRecord(item)) {
      reportInvalidField(report, field, "a check object")
      continue
    }
    const v = item
    const command = parseVerifyCommand(v.command)
    if (command === undefined) {
      // A dropped entry is a required check that will never run: trace it instead of letting a
      // `met` verdict be accepted with no check having run and no record why the check vanished.
      reportInvalidField(report, `${field}.command`, "a non-empty string or an argv string array")
      continue
    }
    const typeRaw = typeof v.type === "string" ? v.type.trim().toLowerCase() : ""
    if (v.type !== undefined && !VERIFY_CHECK_TYPES.has(typeRaw)) reportInvalidField(report, `${field}.type`, "a known check type")
    const type = (VERIFY_CHECK_TYPES.has(typeRaw) ? typeRaw : "custom") as VerifyCheckType
    if (v.id !== undefined && typeof v.id !== "string") reportInvalidField(report, `${field}.id`, "a string")
    const idRaw = typeof v.id === "string" ? v.id.trim() : ""
    // Explicit ids go through the same collision guard as generated ones: resolveVerifyChecks
    // dedupes first-wins, so a repeated explicit id would silently drop an otherwise-valid check.
    let id = idRaw
    if (!id || usedIds.has(id)) {
      const base = id || type
      let suffix = out.length + 1
      while (usedIds.has(`${base}-${suffix}`)) suffix++
      id = `${base}-${suffix}`
    }
    if (v.when !== undefined && v.when !== "always" && v.when !== "broad") reportInvalidField(report, `${field}.when`, '"always" or "broad"')
    const when = v.when === "broad" ? "broad" : "always"
    if (v.required !== undefined && typeof v.required !== "boolean") reportInvalidField(report, `${field}.required`, "a boolean")
    const required = v.required === false ? false : true
    const timeoutMs = readInt(v.timeoutMs, fallbackTimeoutMs, 0, Number.MAX_SAFE_INTEGER, `${field}.timeoutMs`, report)
    if (v.label !== undefined && typeof v.label !== "string") reportInvalidField(report, `${field}.label`, "a string")
    const label = typeof v.label === "string" && v.label.trim() ? v.label.trim() : undefined
    if (v.evidence !== undefined && v.evidence !== "artifact" && v.evidence !== "either" && v.evidence !== "command") reportInvalidField(report, `${field}.evidence`, '"command", "artifact", or "either"')
    const evidence = v.evidence === "artifact" || v.evidence === "either" ? (v.evidence as "artifact" | "either") : "command"
    let artifactPatterns: string[] = []
    if (Array.isArray(v.artifactPatterns)) {
      artifactPatterns = v.artifactPatterns.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean)
      if (artifactPatterns.length !== v.artifactPatterns.length) reportInvalidField(report, `${field}.artifactPatterns`, "non-empty strings")
    } else if (typeof v.artifactPatterns === "string" && v.artifactPatterns.trim()) {
      artifactPatterns = v.artifactPatterns.split("||").map((x) => x.trim()).filter(Boolean)
    } else if (v.artifactPatterns !== undefined) {
      reportInvalidField(report, `${field}.artifactPatterns`, "an array of patterns or a ||-joined string")
    }
    // artifact/either checks require at least one pattern; malformed definitions are dropped deterministically — now with a trace, since the drop unenforces the check.
    if ((evidence === "artifact" || evidence === "either") && artifactPatterns.length === 0) {
      reportInvalidField(report, field, "at least one artifact pattern for artifact evidence")
      continue
    }
    usedIds.add(id)
    out.push({
      id, type, command, timeoutMs, required, when,
      ...(label ? { label } : {}),
      ...(evidence !== "command" ? { evidence } : {}),
      ...(artifactPatterns.length ? { artifactPatterns } : {}),
    })
  }
  return out
}

function resolveVerifyMatrix(evaluator: Record<string, unknown>, env: Readonly<Record<string, string | undefined>>, report: InvalidFieldReport) {
  // Same command forms as verifyChecks: env (always a string) wins, else the configured string or
  // argv array. A present-but-invalid shape traces once instead of silently disabling the verifier;
  // blank/absent reads as unset, silently, as before.
  const verifySource = firstNonEmpty(env.GOAL_LOOP_VERIFY_COMMAND, evaluator.verifyCommand)
  const parsedVerifyCommand = parseVerifyCommand(verifySource)
  const verifyCommand: VerifyCommand = parsedVerifyCommand ?? ""
  if (parsedVerifyCommand === undefined && verifySource !== undefined) {
    reportInvalidField(report, "evaluator.verifyCommand", "a non-empty string or an argv string array")
  }
  const verifyTimeoutMs = readIntFrom([env.GOAL_LOOP_VERIFY_TIMEOUT_MS, evaluator.verifyTimeoutMs], DEFAULTS.verifyTimeoutMs, 0, Number.MAX_SAFE_INTEGER, "evaluator.verifyTimeoutMs", report)
  const verifyProfile = readChoiceFrom([env.GOAL_LOOP_VERIFY_PROFILE, evaluator.verifyProfile], ["default", "broad"], DEFAULTS.verifyProfile, "evaluator.verifyProfile", report)
  const verifyConcurrency = readIntFrom([env.GOAL_LOOP_VERIFY_CONCURRENCY, evaluator.verifyConcurrency], DEFAULTS.verifyConcurrency, 1, 8, "evaluator.verifyConcurrency", report)
  const explicit = parseVerifyChecks(evaluator.verifyChecks, verifyTimeoutMs, report)
  const verifyChecks = explicit.length > 0
    ? explicit
    : verifyCommand
      ? [{ id: "verify-command", type: "custom" as const, command: verifyCommand, timeoutMs: verifyTimeoutMs, required: true, when: "always" as const, label: "verifyCommand", evidence: "command" as const }]
      : []
  return { verifyCommand, verifyTimeoutMs, verifyProfile, verifyChecks, verifyConcurrency }
}


/**
 * Resolves plugin options (opencode.json `plugins[].options`) with environment overrides. The nested
 * `update: { channel: "main"|"dev", mode: "auto"|"off" }` group and the `workModels` allowlist are
 * option-only (no env override) so the CLI and the plugin always read the same source of truth from
 * the config file. Env overrides:
 * GOAL_LOOP_MODEL, GOAL_LOOP_CHECKIN_MINUTES, GOAL_LOOP_MAX_TURNS, GOAL_LOOP_COMMIT_BRANCH,
 * GOAL_LOOP_REQUIRE_COMMIT, GOAL_LOOP_COORDINATOR,
 * GOAL_LOOP_MAX_LOOPS, GOAL_LOOP_MAX_RETRIES, GOAL_LOOP_VERIFY_COMMAND, GOAL_LOOP_VERIFY_TIMEOUT_MS, GOAL_LOOP_VERIFY_PROFILE,
 * GOAL_LOOP_VERIFY_CONCURRENCY, GOAL_LOOP_LEARNING_LOG, GOAL_LOOP_LEARNING_LOG_PATH.
 *
 * Model sources (`GOAL_LOOP_MODEL`, `evaluator.model`, top-level `model`, first non-empty wins) also accept
 * the `inherit` sentinel (aliases `session`/`parent`/`current`/`active`, case-insensitive): the judge then uses
 * the parent session's current model instead of a pinned `provider/model` (see `isInheritModelValue`).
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
  const evaluator = readSection(options.evaluator, "evaluator", report)
  // empty/whitespace strings read as unset — the `str`/`int` posture. The first non-empty source wins, exactly
  // as before; a sentinel value in that source switches the judge from pinned to parent-inherited.
  const rawModel = [env.GOAL_LOOP_MODEL, evaluator.model, options.model].find((v) => (typeof v === "string" ? v.trim() !== "" : v != null))
  const inheritModel = isInheritModelValue(rawModel)
  const model = inheritModel ? undefined : parseModelRef(rawModel)
  if (rawModel !== undefined && !inheritModel && model === undefined) reportInvalidField(report, "evaluator.model", "a provider/model string or object")
  if (evaluator.mode !== undefined && evaluator.mode !== "session" && evaluator.mode !== "independent" && evaluator.mode !== "auto") reportInvalidField(report, "evaluator.mode", '"session", "independent", or "auto"')
  const requested = evaluator.mode === "session" || evaluator.mode === "independent" ? evaluator.mode : "auto"
  const configured = model !== undefined || inheritModel
  const mode = requested === "auto" ? (configured ? "independent" : "session") : requested === "independent" && !configured ? "session" : requested
  // Work-loop model allowlist: blank entries read as unset; an unparseable entry traces and is
  // dropped. Duplicates are harmless (the wake rotation reduces the list to a key set).
  const workModels: ModelRef[] = []
  for (const item of Array.isArray(options.workModels) ? options.workModels : [options.workModels]) {
    const ref = isUnsetField(item) ? undefined : parseModelRef(item)
    if (ref) workModels.push(ref)
    else if (!isUnsetField(item)) reportInvalidField(report, "workModels", "provider/model strings or {providerID,id} objects")
  }
  const verify = resolveVerifyMatrix(evaluator, env, report)
  const learning = readSection(options.learning, "learning", report)
  const learningEnabled = envBool(env.GOAL_LOOP_LEARNING_LOG, readBool(learning.enabled ?? options.learningLog, true, "learning.enabled", report), "GOAL_LOOP_LEARNING_LOG", report)
  const learningPath = readStr(firstNonEmpty(env.GOAL_LOOP_LEARNING_LOG_PATH, learning.path, options.learningLogPath), DEFAULTS.learningPath, "learning.path", report)
  const update = readSection(options.update, "update", report)
  return {
    evaluator: {
      mode,
      ...(model ? { model } : {}),
      inheritModel,
      maxTranscriptChars: readInt(evaluator.maxTranscriptChars, DEFAULTS.maxTranscriptChars, 4_000, Number.MAX_SAFE_INTEGER, "evaluator.maxTranscriptChars", report),
      maxOutputTokens: readInt(evaluator.maxOutputTokens, DEFAULTS.maxOutputTokens, 256, Number.MAX_SAFE_INTEGER, "evaluator.maxOutputTokens", report),
      timeoutMs: readInt(evaluator.timeoutMs, DEFAULTS.timeoutMs, 0, Number.MAX_SAFE_INTEGER, "evaluator.timeoutMs", report),
      verifyCommand: verify.verifyCommand,
      verifyTimeoutMs: verify.verifyTimeoutMs,
      verifyChecks: verify.verifyChecks,
      verifyProfile: verify.verifyProfile,
      verifyConcurrency: verify.verifyConcurrency,
      consensus: readInt(evaluator.consensus, DEFAULTS.consensus, 1, 2, "evaluator.consensus", report) as 1 | 2,
    },
    maxTurns: readIntFrom([env.GOAL_LOOP_MAX_TURNS, options.maxTurns], DEFAULTS.maxTurns, 0, Number.MAX_SAFE_INTEGER, "maxTurns", report),
    stallTurns: readInt(options.stallTurns, DEFAULTS.stallTurns, 0, Number.MAX_SAFE_INTEGER, "stallTurns", report),
    checkinMinutes: readIntFrom([env.GOAL_LOOP_CHECKIN_MINUTES, options.checkinMinutes], DEFAULTS.checkinMinutes, 0, Number.MAX_SAFE_INTEGER, "checkinMinutes", report),
    maxIdleCheckins: readInt(options.maxIdleCheckins, DEFAULTS.maxIdleCheckins, 0, Number.MAX_SAFE_INTEGER, "maxIdleCheckins", report),
    maxRetries: readIntFrom([env.GOAL_LOOP_MAX_RETRIES, options.maxRetries], DEFAULTS.maxRetries, 0, Number.MAX_SAFE_INTEGER, "maxRetries", report),
    maxConditionChars: readInt(options.maxConditionChars, DEFAULTS.maxConditionChars, 0, Number.MAX_SAFE_INTEGER, "maxConditionChars", report),
    systemReminder: readBool(options.systemReminder, false, "systemReminder", report),
    maxLoops: readIntFrom([env.GOAL_LOOP_MAX_LOOPS, options.maxLoops], DEFAULTS.maxLoops, 1, 100, "maxLoops", report),
    workModels,
    learning: {
      enabled: learningEnabled,
      path: learningPath,
    },
    update: {
      channel: readChoice(update.channel, ["main", "dev"], DEFAULTS.updateChannel, "update.channel", report),
      mode: readChoice(update.mode, ["auto", "off"], DEFAULTS.updateMode, "update.mode", report),
    },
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

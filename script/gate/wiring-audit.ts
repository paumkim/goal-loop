/**
 * wiring-audit: repeatable, read-only check that the plugin's documented controls are actually connected.
 *
 * It is deliberately mechanical: every check is a source-level assertion with a concrete file and pattern,
 * so a future edit that disconnects a toggle, a command or a keybinding fails this script instead of silently
 * shipping. It covers the two failure modes the shadow audit found:
 *   1. a control defined but never consumed (dead wiring), and
 *   2. a control whose ON branch works but whose OFF branch does not (one-sided wiring), e.g. the mirror flag.
 *
 * Run: bun script/gate/wiring-audit.ts
 * Exit 0 = every check passed (or sole -h/--help); exit 1 = at least one check failed (details on stdout);
 * exit 2 = usage error (any other argv, usage on stderr).
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

// Validate argv before the scan below: this script takes no arguments.
if (import.meta.main) {
  const argv = process.argv.slice(2)
  const usage = "usage: bun script/gate/wiring-audit.ts"
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage)
    process.exit(0)
  }
  if (argv.length > 0) {
    console.error(usage)
    process.exit(2)
  }
}

const ROOT = join(import.meta.dir, "..", "..")
/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown and stay loud. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}
/**
 * A deleted pinned file must fail its checks in the report, not crash the audit before
 * any PASS/FAIL line prints: a proved-absent read is empty text (every presence check on
 * it fails), while a presence-unknown read (looped symlink, permission) still throws.
 */
const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8")
  } catch (error) {
    if (provesAbsence(error)) return ""
    throw error
  }
}
/** True when present, false when proved absent; presence-unknown errors throw. */
const present = (rel: string): boolean => {
  try {
    statSync(join(ROOT, rel))
    return true
  } catch (error) {
    if (provesAbsence(error)) return false
    throw error
  }
}
const walk = (rel: string, out: string[] = []): string[] => {
  let names: string[]
  try {
    names = readdirSync(join(ROOT, rel))
  } catch (error) {
    if (provesAbsence(error)) return out
    throw error
  }
  for (const name of names) {
    const full = join(rel, name)
    let isDir: boolean
    try {
      isDir = statSync(join(ROOT, full)).isDirectory()
    } catch (error) {
      if (provesAbsence(error)) continue
      throw error
    }
    if (isDir) walk(full, out)
    else if (/\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

interface Check {
  readonly id: string
  readonly ok: boolean
  readonly detail: string
}
const checks: Check[] = []
const check = (id: string, ok: boolean, detail: string): void => {
  checks.push({ id, ok, detail })
}
/** A pattern must occur in a named file, or anywhere under a named directory, at least `min` times. */
const pattern = (id: string, target: string, re: RegExp, min = 1): void => {
  if (!present(target)) {
    check(id, false, `${target}: missing (need >= ${min} match(es) of ${re})`)
    return
  }
  const files = statSync(join(ROOT, target)).isDirectory() ? walk(target) : [target]
  const src = files.map(read).join("\n")
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)
  const count = (src.match(global) ?? []).length
  check(id, count >= min, `${target}: ${count} match(es) of ${re}; need >= ${min}`)
}

// ---- 1. every documented GoalConfig field has at least one consumer outside config.ts -----------------
const CONFIG_FIELDS = [
  "mode", "model", "inheritModel", "maxTranscriptChars", "maxOutputTokens", "timeoutMs",
  "verifyCommand", "verifyTimeoutMs", "verifyChecks", "verifyProfile", "verifyConcurrency", "consensus",
  "maxTurns", "stallTurns", "checkinMinutes", "maxIdleCheckins", "maxRetries", "maxConditionChars",
  "systemReminder", "maxLoops",
  "learning", "update", "commit",
] as const

const consumerSources = walk("src").filter((f) => f !== "src/core/foundation/config.ts")
const consumerText = consumerSources.map(read).join("\n")
const zeroFields = CONFIG_FIELDS.filter((field) => !new RegExp(`\\b${field}\\b`).test(consumerText))
check("config-fields-consumed", zeroFields.length === 0,
  zeroFields.length ? `no consumer for: ${zeroFields.join(", ")}` : `${CONFIG_FIELDS.length}/${CONFIG_FIELDS.length} fields have a consumer`)

// Nested fields that are easy to parse but easy to forget to honor.
pattern("learning-enabled-guard", "src/runtime/controller", /if \(!learning\?\.enabled\) return undefined/)
pattern("learning-path-consumer", "src/runtime/controller", /typeof learning\.path === "string"/)
pattern("update-channel-consumer", "src/plugin/goal-loop/bare.ts", /config\.update\.channel/)
pattern("update-mode-consumer", "src/plugin/goal-loop/bare.ts", /config\.update\.mode !== "auto"/, 2)
pattern("commit-enabled-off", "src/core/coordinator/git.ts", /if \(!request\.enabled\) return \{ required: false/)

// ---- 2. every toggle's OFF branch is reachable --------------------------------------------------------
pattern("maxTurns-zero-disables", "src/runtime/controller", /config\.maxTurns > 0/, 2)
pattern("stallTurns-zero-disables", "src/runtime/controller", /config\.stallTurns > 0/)
pattern("maxRetries-zero-disables", "src/runtime/controller", /config\.maxRetries > 0/, 2)
pattern("system-reminder-on", "src/plugin/host-hooks.ts", /if \(config\.systemReminder\)/)
pattern("consensus-two-branch", "src/runtime/evaluator.ts", /this\.config\.consensus !== 2/)

// The fixed defect: the mirror flag must gate BOTH the server write and the TUI read.
pattern("mirror-flag-stops-writes", "src/plugin/host-adapters.ts", /mirrorEnabledForEnv\(mirrorEnv\)/)
pattern("mirror-flag-stops-reads", "src/tui/app.tsx", /mirrorEnabledForEnv\(mirrorEnv\) \? createGoalMirror\(\)/)
pattern("mirror-read-is-optional", "src/tui/app.tsx", /goalMirror\?\.read\(/)

// ---- 3. command + RPC surface parity ------------------------------------------------------------------
// `/goal` and `/loop` are retired by default; test/plugin/command-registration.test.ts pins the
// registered name set behaviorally, including the test-only legacyCommands seam.
pattern("command-reset-context-registered", "src/plugin/commands.ts", /name: "reset-context"/)
pattern("command-dispatched", "src/plugin/commands/shared.ts", /await controller\.command\(\{/)

// The workspace tool is the agent's only machine-checked path into the blueprint: keep it
// registered at startup and anchored to the calling session's directory, not the instance's.
pattern("workspace-tool-registered", "src/plugin/hooks/tools.ts", /registerWorkspaceTool\(\{/)
pattern("workspace-tool-caller-directory", "src/plugin/hooks/tools.ts", /directoryFor: \(sessionID\) => callerDirectory\(/)

for (const method of ["get", "list", "status", "work", "clear"] as const) {
  pattern(`rpc-${method}-declared`, "src/runtime/rpc.ts", new RegExp(`\\b${method}: \\{`))
  pattern(`rpc-${method}-handled`, "src/runtime/rpc-handlers.ts", new RegExp(`const ${method} = `))
}
pattern("rpc-registered-at-startup", "src/plugin/host-adapters.ts", /ctx\.rpc\.register\(GoalRpc, createRpcHandlers/)
pattern("rpc-changed-event-emitted", "src/plugin/host-adapters.ts", /rpc\.events\.emit\("changed"/)
pattern("rpc-notice-event-emitted", "src/plugin/host-adapters.ts", /rpc\.events\.emit\("notice"/)

// ---- 4. status-dialog keymap is defined and mounted ----------------------------------------------------
const dialogKeys = read("src/core/ui/dialog-keys.ts")
const binds = [...dialogKeys.matchAll(/bind: "([^"]+)"/g)].map((m) => m[1]!)
const expectedBinds = ["p", "c", "r", "up", "down", "pageup", "pagedown", "home", "end"]
const missingBinds = expectedBinds.filter((b) => !binds.includes(b))
check("dialog-core-binds-defined", missingBinds.length === 0,
  missingBinds.length ? `missing: ${missingBinds.join(", ")}` : `${expectedBinds.length}/${expectedBinds.length} core binds`)
pattern("dialog-keymap-mounted", "src/tui/app.tsx", /commands: dialogStatusCommands\(\{/)

// Optional chords must be absent when their host dep is absent and present when it is wired.
// Digit chords are generated (`bind: String(row)`), the other two are literals.
for (const [chord, dep, patternText] of [
  ["1", "transcriptFor", "bind: String(row)"],
  ["m", "foreignMoreVisible", 'bind: "m"'],
  ["t", "toggleView", 'bind: "t"'],
] as const) {
  const has = dialogKeys.includes(patternText)
  check(`dialog-chord-${chord}`, has, `"${chord}" present when ${dep} is wired via ${patternText}: ${has}`)
}

// ---- 5. env surface is documented in every public doc that lists it -----------------------------------
// install.html is a public env reference too: gating only README/config lets it drift silently.
const allSrcText = walk("src").map(read).join("\n")
const envNames = new Set(allSrcText.match(/GOAL_LOOP_[A-Z0-9_]+/g) ?? [])
const ENV_DOCS = [
  ["env-documented-readme", "README.md"],
  ["env-documented-config", "docs/config.html"],
  ["env-documented-install", "docs/install.html"],
] as const
for (const [id, file] of ENV_DOCS) {
  const doc = read(file)
  const missing = [...envNames].filter((name) => !doc.includes(name))
  check(id, missing.length === 0, missing.length ? `undocumented: ${missing.join(", ")}` : `${envNames.size}/${envNames.size} vars documented`)
}

// ---- 6. coordinator merge wake is a one-shot gate directive -------------------------------------------
pattern("merge-wake-one-shot-text", "src/core/coordinator/coordinator-wait.ts", /Merge now — no pre-checks/)
pattern("merge-wake-first-and-only", "src/core/coordinator/coordinator-wait.ts", /as your first and only action/)
pattern("merge-wake-owned-by-gate", "src/plugin/hooks/standby.ts", /mergeTurnWakeText\(slug, bin, mainRepo\)/)
pattern("merge-wake-verbatim-on-read", "src/plugin/hooks/messaging.ts", /isMergeTurnWakeText/)

// The retired "drain the merge queue yourself" path must not survive next to the one-shot rule.
const plannerSrc = read("src/agents/prompts/planner.ts")
const waitSrc = read("src/core/coordinator/coordinator-wait.ts")
check(
  "retired-poll-directive-absent",
  !/on that wake, run/.test(plannerSrc) && !/drain the merge queue/.test(waitSrc),
  "no retired poll-the-queue directive in the agent flow or the gate",
)
// ---- 7. retired surfaces stay retired; setup-closure wiring stays connected ----------------------------
// Negative/exhaustiveness invariants migrated here from the residual src-read test pins
// (residual-src-read-gate-sweep): a behavioral test can red only on code it exercises, so retired-symbol
// absence, legacy-name absence and per-file log-site counts are mechanical source assertions — this
// script's job. Reachable behavior stays in tests (plugin ids via the default exports, loop admission
// via injected deps, registry/planner via capture harnesses); what has no harness is pinned here.
const stripComments = (raw: string): string => raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
// Platform branching has one source of truth: the foundation helper reads process.platform and
// every other module branches on it, so a raw comparison here would be an untested second copy.
{
  const offenders = walk("src")
    .filter((file) => file !== "src/core/foundation/host-platform.ts")
    .filter((file) => stripComments(read(file)).includes("process.platform"))
  check("platform-checks-via-foundation", offenders.length === 0,
    offenders.length ? `raw process.platform in: ${offenders.join(", ")}` : "process.platform appears only in host-platform.ts")
}
const absentWords = (id: string, files: readonly string[], words: readonly string[], strip = false): void => {
  const hits: string[] = []
  for (const file of files) {
    // Absence in an empty read would pass vacuously; a missing file proves nothing.
    if (!present(file)) { hits.push(`${file}: missing`); continue }
    const text = strip ? stripComments(read(file)) : read(file)
    for (const word of words) if (new RegExp(`\\b${word.replace(/[.*+?^${"}"}()|[\]\\]/g, "\\$&")}\\b`).test(text)) hits.push(`${file}:${word}`)
  }
  check(id, hits.length === 0, hits.length ? `still present: ${hits.join(", ")}` : `${words.length} retired term(s) absent from ${files.length} file(s)`)
}
absentWords("retired-headless-symbols-absent", ["src/runtime/background.ts", "src/plugin/hooks/tools.ts", "src/plugin/host-hooks.ts"], [
  "noteHeadless", "settleHeadless", "headlessCount", "headlessToolSignal", "headlessReportName",
  "headlessReportNameFromText", "HEADLESS_DISPATCH_TOOLS", "HeadlessToolEvent", "HeadlessToolSignal",
  "headless_run", "headless_prompt", "headless_wait", "headless_stop",
])
absentWords("retired-legacy-loop-symbols-absent", ["src/runtime/controller/core.ts", "src/runtime/evaluator.ts", "src/runtime/compactor.ts"], [
  "loopAdvance", "armFromPrompt", "onCompactionLanded", "nextGoal", "summarize", "compactAtBoundary", "isBusy", "passGate",
])
absentWords("retired-identifier-vocabulary-absent", [
  "src/index.ts", "src/runtime/evaluator.ts", "src/core/judging/evaluator-agent.ts", "src/core/prompts.ts",
  "src/plugin/setup.ts", "src/plugin/harness/index.ts", "src/core/prompts/evaluator.ts", "src/core/ui/hud.ts", "src/agents/registry.ts",
], ["judgeChildren", "pluginJudgeIDs", "spawnJudge", "judgeGenerate", "asJudgeError", "armScope", "PLANNER_AGENT_ID", "plannerChildren"])
{
  const legacyHits: string[] = []
  for (const file of ["src/plugin/setup.ts", "src/tui/app.tsx", "src/core/judging/mirror.ts"]) {
    const text = read(file)
    for (const term of ["opencode-goal.tui", "opencode-goal-mirror", 'PLUGIN_ID = "opencode-goal"']) if (text.includes(term)) legacyHits.push(`${file}:${term}`)
  }
  check("legacy-product-names-absent", legacyHits.length === 0, legacyHits.length ? `still present: ${legacyHits.join(", ")}` : "no pre-rename product name in setup/app/mirror sources")
  const present: Array<[string, string]> = [
    ["src/plugin/setup.ts", "evaluatorChildren"], ["src/plugin/setup.ts", "nativeVerdict"], ["src/plugin/setup.ts", "spawnEvaluator"],
    ["src/runtime/evaluator.ts", "evaluatorGenerate"], ["src/agents/prompts/evaluator.ts", "armPlanScope"],
    ["src/agents/planner.ts", "PLAN_COMPLETION_KIND"], ["src/plugin/harness/index.ts", "PLAN_COMPLETION_KIND"],
    ["src/core/foundation/config.ts", "GOAL_LOOP_"],
  ]
  const missing = present.filter(([file, term]) => !read(file).includes(term)).map(([file, term]) => `${file}:${term}`)
  check("evaluator-wiring-present", missing.length === 0, missing.length ? `missing: ${missing.join(", ")}` : `${present.length} evaluator wiring terms present`)
}
{
  const commandSrc = read("src/plugin/goal-loop/command.ts")
  const rawSrc = read("src/plugin/goal-loop/raw-directive.ts")
  const sharedSrc = read("src/plugin/commands/shared.ts")
  const registrySrc = read("src/agents/registry.ts")
  const armCalls = sharedSrc.match(/await arm\s*\(\{/g)?.length ?? 0
  const problems: string[] = []
  for (const [name, src] of [["command.ts", commandSrc], ["raw-directive.ts", rawSrc]] as const) {
    if (!/startQueueLoop\s*\(/.test(src)) problems.push(`${name}: no startQueueLoop(`)
    if (!src.includes("maxLoops")) problems.push(`${name}: no maxLoops`)
    if (/\barm\s*\(/.test(src)) problems.push(`${name}: still calls arm(`)
  }
  if (armCalls !== 1) problems.push(`shared.ts: ${armCalls} await arm({ call(s), need exactly 1`)
  if (!sharedSrc.includes("executeArming")) problems.push("shared.ts: no executeArming")
  const updates = registrySrc.match(/editor\.update\(/g)?.length ?? 0
  if (updates !== 1) problems.push(`registry.ts: ${updates} editor.update( call(s), need exactly 1`)
  if (!registrySrc.includes('agent.name = asAgentName("Evaluator")')) problems.push("registry.ts: Evaluator name missing")
  if (!registrySrc.includes("agent.hidden = false")) problems.push("registry.ts: visible-agent flag missing")
  check("loop-admission-wiring", problems.length === 0, problems.length ? problems.join("; ") : "both /loop paths start the queue loop; one /goal arm({ kernel; one visible Evaluator")
}
{
  const appText = stripComments(["src/tui/app.tsx", "src/tui/actions.ts", "src/tui/app-helpers.ts"].map(read).join("\n"))
  const mountText = stripComments(read("src/tui/mount.tsx"))
  const problems: string[] = []
  if (/error\.stack/.test(appText)) problems.push("app/actions/helpers render error.stack")
  if (/String\(error instanceof Error \? error : error\)/.test(appText)) problems.push("tautological raw-error String() in a toast")
  if (/safeToast\(\{ title: "(?!goal-loop notice handler failed)[^"]*failed"/.test(appText)) problems.push("a failed-action toast bypasses toastError")
  if (appText.includes("catch {}")) problems.push("app/actions/helpers swallow a fault in an empty catch")
  const fallback = appText.slice(appText.indexOf("<ErrorBoundary"), appText.indexOf("</ErrorBoundary>"))
  if (!fallback.includes('logUiError("dialog render failed", error)')) problems.push("ErrorBoundary fallback lost its full-error log call")
  if (!fallback.includes("{userFacingError(error)}")) problems.push("ErrorBoundary fallback lost its plain user line")
  if (mountText.includes("catch {}")) problems.push("mount swallows a fault in an empty catch")
  if (mountText.includes("MENU_WIRING")) problems.push("mount regained the always-true MENU_WIRING guard")
  if (mountText.includes("wiring.copy")) problems.push("mount regained wiring.copy")
  const counted: Array<[string, number, RegExp | string]> = [
    ["src/tui/hud/card.tsx", 6, /catch \{\s*\}/],
    ["src/tui/dialog/status/body.tsx", 11, "catch {"],
    ["src/tui/session-cache.ts", 3, "catch {"],
    ["src/tui/rpc-pump-setup.ts", 5, "catch {"],
    ["src/tui/history/index.tsx", 2, /catch \{\s*\}/],
  ]
  for (const [file, expected, silent] of counted) {
    const text = stripComments(read(file))
    const found = text.match(/logUiError\(/g)?.length ?? 0
    if (found !== expected) problems.push(`${file}: ${found} logUiError site(s), need exactly ${expected}`)
    if (typeof silent === "string" ? text.includes(silent) : silent.test(text)) problems.push(`${file}: silent empty catch`)
  }
  check("tui-error-surface-guards", problems.length === 0, problems.length ? problems.join("; ") : "no raw stack/tautology/silent catch; ErrorBoundary slice and per-file log counts hold")
}
// ---- 8. plugin pin-suite invariants (src-read-pin-residuals) -------------------------------------------
// Migrated out of source-text pin tests: absence invariants a behavioral test cannot red. The
// harness has one injected dispatch owner, and the retired evaluator wake guard cannot come back
// in the router or the harness (its terms were removed with the state machine).
{
  const harness = stripComments(read("src/plugin/harness/index.ts"))
  const fallbacks = ["input.dispatch ??", "controller().command(args)"].filter((dead) => harness.includes(dead))
  check("harness-dispatch-single-owner", fallbacks.length === 0,
    fallbacks.length ? `dead dispatch fallback: ${fallbacks.join(", ")}` : "one injected dispatch owner, no controller fallback")

  const wakeHits: string[] = []
  for (const file of ["src/runtime/events.ts", "src/plugin/harness/index.ts"]) {
    const text = stripComments(read(file))
    for (const term of ["childParents", "wakePending", "wakeRunning"]) {
      if (new RegExp(`\\b${term}\\b`).test(text)) wakeHits.push(`${file}:${term}`)
    }
  }
  if (stripComments(read("src/runtime/events.ts")).includes("internalAgent === EVALUATOR_AGENT_ID")) wakeHits.push("events.ts: internalAgent === EVALUATOR_AGENT_ID")
  check("retired-wake-guard-absent", wakeHits.length === 0,
    wakeHits.length ? `still present: ${wakeHits.join(", ")}` : "retired wake-guard terms absent; judging is stream-idle only")
}
// ---- report -------------------------------------------------------------------------------------------
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.id.padEnd(34)} ${c.detail}`)
const failed = checks.filter((c) => !c.ok).length
console.log(`\nwiring-audit: ${checks.length - failed}/${checks.length} checks passed`)
if (failed > 0) process.exit(1)

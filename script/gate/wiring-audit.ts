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
const CONFIG_FIELDS = ["workModels", "commit"] as const

const consumerSources = walk("src").filter((f) => f !== "src/core/foundation/config.ts")
const consumerText = consumerSources.map(read).join("\n")
const zeroFields = CONFIG_FIELDS.filter((field) => !new RegExp(`\\b${field}\\b`).test(consumerText))
check("config-fields-consumed", zeroFields.length === 0,
  zeroFields.length ? `no consumer for: ${zeroFields.join(", ")}` : `${CONFIG_FIELDS.length}/${CONFIG_FIELDS.length} fields have a consumer`)

// Nested fields that are easy to parse but easy to forget to honor.
pattern("work-models-consumed", "src/plugin/setup.ts", /workModels: config\.workModels/)
pattern("commit-enabled-off", "src/core/coordinator/git.ts", /if \(!request\.enabled\) return \{ required: false/)

// ---- 3. command + RPC surface parity ------------------------------------------------------------------
// `/goal` and `/loop` are retired; test/plugin/command-registration.test.ts pins the registered
// name set behaviorally.
pattern("command-reset-context-registered", "src/plugin/commands.ts", /name: "reset-context"/)
pattern("command-dispatched", "src/plugin/commands/reset-context.ts", /await session\.compact\(args\.sessionID\)/)

// The workspace tool is the agent's only machine-checked path into the blueprint: keep it
// registered at startup and anchored to the calling session's directory, not the instance's.
pattern("workspace-tool-registered", "src/plugin/hooks/tools.ts", /registerWorkspaceTool\(\{/)
pattern("workspace-tool-caller-directory", "src/plugin/hooks/tools.ts", /directoryFor: \(sessionID\) => callerDirectory\(/)

for (const method of ["work", "stop"] as const) {
  pattern(`rpc-${method}-declared`, "src/runtime/rpc.ts", new RegExp(`\\b${method}: \\{`))
  pattern(`rpc-${method}-handled`, "src/runtime/rpc-handlers.ts", new RegExp(`const ${method} = `))
}
pattern("rpc-registered-at-startup", "src/plugin/host-adapters.ts", /ctx\.rpc\.register\(GoalRpc, createRpcHandlers/)
pattern("rpc-notice-event-emitted", "src/plugin/host-adapters.ts", /rpc\.events\.emit\("notice"/)
pattern("rpc-tab-event-emitted", "src/plugin/host-adapters.ts", /rpc\.events\.emit\("tab"/)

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
const waitSrc = read("src/core/coordinator/coordinator-wait.ts")
check(
  "retired-poll-directive-absent",
  !/drain the merge queue/.test(waitSrc),
  "no retired poll-the-queue directive in the gate",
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
absentWords("retired-legacy-loop-symbols-absent", ["src/runtime/compactor.ts", "src/runtime/events.ts", "src/plugin/setup.ts"], [
  "loopAdvance", "armFromPrompt", "onCompactionLanded", "nextGoal", "summarize", "compactAtBoundary", "passGate",
])
absentWords("retired-identifier-vocabulary-absent", [
  "src/index.ts", "src/plugin/setup.ts", "src/plugin/host-hooks.ts", "src/core/ui/hud.ts",
], ["judgeChildren", "pluginJudgeIDs", "spawnJudge", "judgeGenerate", "asJudgeError", "armScope", "PLANNER_AGENT_ID", "plannerChildren"])
{
  const legacyHits: string[] = []
  for (const file of ["src/plugin/setup.ts", "src/tui/app.tsx"]) {
    const text = read(file)
    for (const term of ["opencode-goal.tui", "opencode-goal-mirror", 'PLUGIN_ID = "opencode-goal"']) if (text.includes(term)) legacyHits.push(`${file}:${term}`)
  }
  check("legacy-product-names-absent", legacyHits.length === 0, legacyHits.length ? `still present: ${legacyHits.join(", ")}` : "no pre-rename product name in setup/app/mirror sources")
  const present: Array<[string, string]> = [
    ["src/plugin/setup.ts", "createSetupWorkWatcher"], ["src/plugin/setup.ts", "createIdleProbe"],
    ["src/plugin/setup.ts", "deliverMessageWake"], ["src/plugin/host-hooks.ts", "handleWorkDirective"],
    ["src/plugin/commands.ts", "reset-context"], ["src/core/foundation/config.ts", "GOAL_LOOP_"],
    // The TUI stop layer joins the host submit chain and clears the composer by the shared id
    // constants, so a literal at the call site cannot drift from the exported contract.
    ["src/tui/app.tsx", "dispatch(PROMPT_CLEAR_COMMAND_ID)"], ["src/tui/work-stop.ts", "WORK_STOP_COMMAND_ID"],
  ]
  const missing = present.filter(([file, term]) => !read(file).includes(term)).map(([file, term]) => `${file}:${term}`)
  check("work-loop-wiring-present", missing.length === 0, missing.length ? `missing: ${missing.join(", ")}` : `${present.length} work-loop wiring terms present`)
}
{
  const appText = stripComments(["src/tui/app.tsx", "src/tui/app-helpers.ts", "src/tui/notices.ts", "src/tui/rpc-pump-setup.ts"].map(read).join("\n"))
  const mountText = stripComments(read("src/tui/mount.tsx"))
  const problems: string[] = []
  if (/error\.stack/.test(appText)) problems.push("app/helpers render error.stack")
  if (/String\(error instanceof Error \? error : error\)/.test(appText)) problems.push("tautological raw-error String() in a toast")
  if (appText.includes("catch {}")) problems.push("app/helpers swallow a fault in an empty catch")
  if (!mountText.includes("<ErrorBoundary")) problems.push("mount lost its ErrorBoundary")
  if (mountText.includes("catch {}")) problems.push("mount swallows a fault in an empty catch")
  if (mountText.includes("MENU_WIRING")) problems.push("mount regained the always-true MENU_WIRING guard")
  if (mountText.includes("wiring.copy")) problems.push("mount regained wiring.copy")
  const counted: Array<[string, number]> = [
    ["src/tui/app.tsx", 1],
    ["src/tui/app-helpers.ts", 2],
    ["src/tui/notices.ts", 3],
    ["src/tui/rpc-pump-setup.ts", 4],
  ]
  for (const [file, expected] of counted) {
    const found = stripComments(read(file)).match(/logUiError\(/g)?.length ?? 0
    if (found !== expected) problems.push(`${file}: ${found} logUiError site(s), need exactly ${expected}`)
  }
  check("tui-error-surface-guards", problems.length === 0, problems.length ? problems.join("; ") : "no raw stack/tautology/silent catch; ErrorBoundary present and per-file log counts hold")
}
// ---- 8. plugin pin-suite invariants (src-read-pin-residuals) -------------------------------------------
// Migrated out of source-text pin tests: absence invariants a behavioral test cannot red.
{
  const wakeHits: string[] = []
  const text = stripComments(read("src/runtime/events.ts"))
  for (const term of ["childParents", "wakePending", "wakeRunning"]) {
    if (new RegExp(`\\b${term}\\b`).test(text)) wakeHits.push(`src/runtime/events.ts:${term}`)
  }
  check("retired-wake-guard-absent", wakeHits.length === 0,
    wakeHits.length ? `still present: ${wakeHits.join(", ")}` : "retired wake-guard terms absent; the router only tracks background work")
}
// ---- report -------------------------------------------------------------------------------------------
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.id.padEnd(34)} ${c.detail}`)
const failed = checks.filter((c) => !c.ok).length
console.log(`\nwiring-audit: ${checks.length - failed}/${checks.length} checks passed`)
if (failed > 0) process.exit(1)

/**
 * Startup workflow scaffold: templates and layout logic for first-run / re-run bootstrap.
 *
 * Pure layout decisions and template content live here; all fs writes are intentional, idempotent,
 * and never overwrite existing user content. Callers wire this from bootstrap/setup entrypoints.
 */
import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { errorSignature } from "../errors/index.ts"
import { isRecord } from "./record.ts"
import { ensureIntegrationBranch } from "./integration-branch.ts"
import { migrateLegacyTermDir } from "./legacy-term-migration.ts"
import { pathPresence, presentOrUnknown, provesAbsence } from "./presence.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"
import { ensureDir, ensureFile } from "./scaffold-write.ts"
import { STANDING_APPROVALS_REL, STANDING_APPROVALS_TEMPLATE } from "./standing-approvals.ts"
import type { ManagedFile } from "./workspace-refresh.ts"
import { ensureInitialCommit } from "./workspace-init.ts"
export { migrateLegacyTermDir }

export interface WorkflowLayoutResult {
  readonly created: string[]
  readonly existing: string[]
  readonly notes: string[]
}

/** Minimal, repo-agnostic SPEC template seeded only when SPEC.md is absent. */
export function specTemplate(): string {
  return `# SPEC

## Purpose
Describe what this project does and the outcome this workflow should deliver.

## Acceptance criteria
- [ ] Define concrete, verifiable conditions for "done".
- [ ] List user-visible behavior, interfaces, or artifacts that must exist.
- [ ] Note any constraints (performance, compatibility, security, policy).

## Verification
Record how acceptance is proven (commands, tests, screenshots, manual checks) and capture fresh evidence in the transcript/output.

- [ ] Commands/checks to run:
- [ ] Expected results:

## Notes
- Keep this file updated as the source of truth for scope and acceptance.
`
}

/** Minimal docs index/maintenance note seeded only when docs/README.md is absent. */
export function docsReadmeTemplate(): string {
  return `# Docs

This directory holds project documentation.

## What belongs here
- User-facing guides, architecture notes, and maintenance/runbook docs.
- Keep docs close to the behavior they describe and update them with code changes.

## Maintenance
- Prefer small, factual docs over stale long-form prose.
- When behavior, setup, or workflows change, update the relevant doc in the same change.
- Link important docs from the project README if one exists.
`
}

/** Short maintainer/workflow guide seeded only when MAINTAINER.md is absent. */
export function maintainerTemplate(): string {
  return `# Maintainer workflow

A minimal, repeatable workflow for making changes safely.

## Where things go
- **Specs / acceptance:** define or update the task's acceptance and verification (see \`SPEC.md\` if present) before or alongside implementation.
- **Code & tests:** implement in the appropriate source locations; keep changes scoped to the task.
- **Docs:** update user/maintainer docs when behavior or workflow changes.
- **Runtime/state:** local runtime artifacts (caches, learnings, locks, scratch worktree/state) are not source-of-truth and should stay untracked.

## How work moves
1. **Claim scope:** identify the task and the files/areas in scope.
2. **Isolate work:** do work in a dedicated branch/work area (e.g. a task worktree) rather than directly on the main integration branch.
3. **Implement & verify:** make the change, run the checks/tests the acceptance requires, capture fresh evidence; a step done twice becomes a script, not a manual repeat.
4. **Submit:** commit with a clear message and submit the work for integration/review.
5. **Merge/land:** only the designated integration/merge step lands changes on the target branch after required checks pass. "Done" means landed (or submitted per your process), not just edited locally.

## Handoff
- Leave a short note of what changed, how it was verified, and anything unfinished or risky for the next person.
`
}

/** Raw user-idea intake seeded only when IDEAS.md is absent. Intake, not history. */
export function ideasTemplate(): string {
  return `# IDEAS
Raw ideas live here: one line each, newest on top. The user drops ideas; the agent triages them into \`SPEC.md\` or the improvement backlog and removes the line it handled. Once an idea is promoted, it leaves this file.
`
}
/** Canonical-names glossary seeded only when GLOSSARY.md is absent. Cross-stack, short, actionable. */
export function glossaryTemplate(): string {
  return `# GLOSSARY

One canonical name per concept. Code and docs use the canonical name; any other word is a synonym
that must be mapped before it reaches a symbol.

## How to use
- When a user names a concept, map their word to the canonical term below before writing code.
- If a word has no entry, append one in the same \`Canonical:\` / \`Do NOT call it:\` shape.
- Never invent a new name for an existing concept: one concept, one name.

## Entries

<!-- Example entry (replace or delete):
Canonical: Account
Do NOT call it: customer, client, tenant
-->

<!-- TODO: append new concepts here as they appear; keep exactly one canonical name each. -->
`
}

/** Hard rules + per-stack boundary enforcement seeded only when CONVENTIONS.md is absent. */
export function conventionsTemplate(): string {
  return `# CONVENTIONS

Hard rules. Follow these unless the current task explicitly overrides a rule.

## Rules
1. **Never rename a public symbol unless the task says "rename".** A rename is not a side effect of
   another change; keep existing names and signatures stable by default.
2. **Map unknown words to GLOSSARY canonical terms; never invent a name.** If a concept is missing
   from \`GLOSSARY.md\`, add an entry there first.
3. **New behavior = new file + new export.** Do not rewrite an existing signature to make room for
   new behavior; add a new module and a new export instead.
4. **One-direction imports: \`app -> features -> shared\`.** Layers import downward only. A
   cross-feature import goes through the target feature's public \`index.ts\`, never deep into its
   files.
5. **Renames are their own atomic codemod task.** Do a rename as a separate change with the check
   passing; never bundle a rename with a feature or fix.
6. **Every change ends with the check command passing.** Run the project check (see
   \`script/check-boundaries.mjs\` and any \`check\` script) and paste fresh output in the handoff.
7. **Performance flow: favor the fastest, lightest shape that still meets the requirement.** New
   code, projects and apps default to fast loading, fast rendering and fast running. No synchronous
   spawn, full-file scan or full-history walk on a per-request, per-tick or startup path unless it is
   bounded and measured; defer or cache work most calls never need; measure before and after an
   optimization and keep behavior and output identical. Speed is lost in a messy workspace, so keep
   one concern per folder, leave no stray files, and let a step done twice become a script.

## Boundary enforcement per stack
Wire the real tool for the detected stack; \`script/check-boundaries.mjs\` prints the exact next step and exits 2 until the rule is actually evaluated, so an unwired starter never reads as a pass.

| Stack | Tool | Where to configure |
| --- | --- | --- |
| TypeScript / JavaScript | \`eslint-plugin-boundaries\` or \`dependency-cruiser\` | ESLint config / \`.dependency-cruiser.js\` |
| Python | \`import-linter\` | \`.importlinter\` contracts |
| Java / Kotlin | ArchUnit | an \`ArchitectureTest\` |
| Any language | a boundaries test | assert import direction in a test that fails on a forbidden edge |

A language-agnostic boundaries test: build the import graph, then fail when any edge points against
the one-way rule (\`app -> features -> shared\`, cross-feature only via \`index.ts\`). This works
without a linter and encodes the same rule as the table above.
`
}

/** Starter architecture decision record for vertical slices, seeded only when absent. */
export function adrVerticalSliceTemplate(): string {
  return `# 0001 — Vertical slice boundaries

- Status: Accepted

## Context
The codebase is organised as vertical slices: each feature owns its own code and exposes a small
public surface. Without an import rule, slices grow hidden dependencies on each other's internals and
turn back into a layered tangle.

## Decision
Use vertical slices with a single-direction import rule:

\`app -> features -> shared\`

- \`app\` wires features together and may import feature \`index.ts\` files.
- \`features/<name>\` owns its slice and exposes its public surface in \`index.ts\`. A feature never
  imports another feature's internals; a cross-feature call goes through that feature's \`index.ts\`.
- \`shared\` holds cross-cutting utilities and imports no \`app\` or \`features\` code.

The rule is enforced by the stack's boundary tool (see \`CONVENTIONS.md\`);
\`script/check-boundaries.mjs\` prints the wiring for the detected stack and exits 2 until it is wired.

## Consequences
- Slices stay independently changeable and testable.
- A new cross-boundary dependency requires an explicit, reviewable public export.
- New behavior gets a new file and export rather than growing an existing module.
`
}

/** Cross-stack boundary-check starter: exits 2 (not evaluated) until the real tool is wired, and
 *  reports content/unknown stacks as not applicable; it never reports a pass it did not compute. */
export function boundaryCheckTemplate(): string {
  return `#!/usr/bin/env node
/**
 * Boundary-check starter (goal-loop maintenance scaffold).
 *
 * Prints how to wire the real boundary tool for the detected stack, then exits 2: the rule was
 * never evaluated, so this must not read as a pass. Content/static sites and unknown stacks have
 * no source graph to guard and exit 0. Replace the TODO at the end with the real check.
 *
 * Run: node script/check-boundaries.mjs   (or: bun script/check-boundaries.mjs)
 * Exit: 0 = no application source graph to guard, 2 = boundary rule not evaluated (wire the tool), 1 = violation.
 */
import { statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const has = (name) => { try { statSync(join(root, name)); return true; } catch (error) { return error?.code !== "ENOENT" && error?.code !== "ENOTDIR"; } }; // looped manifest (ELOOP) counts present

// No source root and only content markers means a static/content site: no module graph to guard.
const isContentSite = () => !["src", "app", "lib", "features", "packages", "index.js", "index.ts", "main.js", "main.ts"].some(has) && ["index.html", "content", "_posts", "public", "assets"].some(has);

function detectStack() {
  if (isContentSite()) return "content";
  if (["package.json", "tsconfig.json", "deno.json"].some(has)) return "js";
  if (["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"].some(has)) return "python";
  if (["build.gradle", "build.gradle.kts", "pom.xml"].some(has)) return "jvm";
  if (has("Cargo.toml")) return "rust";
  if (has("go.mod")) return "go";
  return "unknown";
}

const guidance = {
  content: "Content/static site detected: no application source graph, so the app -> features -> shared boundary rule is not applicable; this check stays a no-op (wire a code boundary tool if real modules appear).\\n",
  js: "TypeScript/JavaScript detected.\\n" +
    "  Wire one of:\\n" +
    "  - dependency-cruiser: npm i -D dependency-cruiser && npx depcruise --init\\n" +
    "  - eslint-plugin-boundaries: npm i -D eslint-plugin-boundaries, then add element rules in ESLint\\n" +
    "  Enforce: app -> features -> shared; cross-feature only via features/*/index.ts.\\n" +
    "  Then replace the TODO below with: npx depcruise src   (or: npx eslint .)",
  python: "Python detected.\\n" +
    "  Wire import-linter: pip install import-linter, add [importlinter] to pyproject.toml,\\n" +
    "  then define layered/forbidden contracts for app -> features -> shared.\\n" +
    "  Then replace the TODO below with: lint-imports",
  jvm: "Java/Kotlin detected.\\n" +
    "  Wire ArchUnit: add com.tngtech.archunit:archunit-junit5 and write an ArchitectureTest asserting\\n" +
    "  the layered architecture app -> features -> shared.\\n" +
    "  Then replace the TODO below with: ./gradlew test   (or: mvn -q test)",
  rust: "Rust detected. Enforce module direction with a test over the crate/module graph (app -> features -> shared).",
  go: "Go detected. Enforce import direction with a test that walks the package import graph (app -> features -> shared).",
  unknown: "Could not infer a stack. This starter no-ops until you pick a boundary tool.\\n" +
    "  Language-agnostic option: write a test that builds the import graph and fails on any edge that\\n" +
    "  breaks app -> features -> shared (cross-feature only via index.ts).",
};

const stack = detectStack();
process.stdout.write("check-boundaries: detected stack: " + stack + "\\n");
process.stdout.write(guidance[stack] + "\\n");
// A content site and an unknown stack have no application source graph: nothing to evaluate.
if (stack === "content" || stack === "unknown") process.exit(0);

process.stdout.write("Boundary rule: app -> features -> shared; cross-feature imports only through index.ts.\\n");
process.stderr.write("check-boundaries: NOT EVALUATED (" + stack + "): wire the boundary tool above, then replace the TODO in this script.\\n");

// TODO: run the real boundary check and exit non-zero on a violation.
process.exit(2);
`
}

/** Marked AGENTS.md pointer to the maintenance docs. Appended only when the markers are absent. */
export function maintenancePointerBlock(checkCommand: string): string {
  return `<!-- goal-loop:maintenance:start -->
## Maintenance scaffold (goal-loop)

Read these before changing behavior:
- \`GLOSSARY.md\` — canonical names; map the user's word to the canonical term and append new terms.
- \`CONVENTIONS.md\` — hard rules (no silent renames, new behavior = new file + export, one-way imports; performance flow: fastest, lightest shape that still meets the requirement); automation-first: a step done twice becomes a script, prefer machine checks to hand edits.
- \`docs/adr/\` — architecture decisions; start with \`0001-vertical-slice-boundaries.md\`.
- \`IDEAS.md\` — raw user ideas to triage into the spec or backlog.
- Check command: \`${checkCommand}\`.
  - A linked worktree may not have the check script: \`script/\` is often gitignored, so only the
    main checkout carries it. Run the check from the main checkout when a worktree lacks it.
<!-- goal-loop:maintenance:end -->`
}

export const MAINTENANCE_START_MARKER = "<!-- goal-loop:maintenance:start -->"
export const MAINTENANCE_END_MARKER = "<!-- goal-loop:maintenance:end -->"

/** Append missing gitignore lines (exact trimmed-line match). Never removes existing lines. */
export function appendGitignoreRules(projectRoot: string, wanted: readonly string[], notes?: string[]): { created: boolean; added: string[]; existed: boolean } {
  const gitignorePath = join(projectRoot, ".gitignore")
  let existed = false
  let content = ""
  try {
    if (lstatSync(gitignorePath).isSymbolicLink()) {
      notes?.push(`.gitignore: is a symlink, left unchanged`)
      return { created: false, added: [], existed: true }
    }
  } catch (error) {
    if (!provesAbsence(error)) {
      notes?.push(`.gitignore: could not be inspected (${errorSignature(error)}), left unchanged`)
      return { created: false, added: [], existed: true }
    }
  }
  try {
    content = readFileSync(gitignorePath, "utf8")
    existed = true
  } catch (error) {
    // A read that fails with ENOENT is only a proved absence when the entry itself is absent:
    // a dangling symlink reads as ENOENT but is present, and writing would create its target.
    if (!provesAbsence(error) || presentOrUnknown(gitignorePath)) {
      // Existing (or presence-unknown) but unreadable: appending from an empty read would
      // rewrite the file with only the wanted rules and drop every existing line. Leave it
      // unchanged and trace it in `notes`, or the missing rules leave no sign anything failed.
      notes?.push(`.gitignore: could not be read (${errorSignature(error)}), left unchanged`)
      return { created: false, added: [], existed: true }
    }
  }
  const lines = content.split("\n").map((line) => line.trim())
  const missing = wanted.filter((entry) => !lines.includes(entry))
  if (missing.length === 0) return { created: false, added: [], existed }
  const prefix = content.length === 0 || content.endsWith("\n") ? "" : "\n"
  writeFileSync(gitignorePath, content + prefix + missing.join("\n") + "\n", "utf8")
  return { created: !existed, added: missing, existed }
}

/** Runtime/state gitignore rules that must stay untracked (worktrees, one-shot handoff notes, journals, coordinator state). Tracked workflow docs are never added here. */
export const RUNTIME_GITIGNORE_RULES: readonly string[] = [
  "worktree/",
  // Legacy: worktrees left by pre-migration leases stay ignored until migrate-worktree-dir moves them.
  "worktrees/",
  ".goal-loop/learnings.jsonl",
  // Standing approvals are one person's grants at this checkout, shared by its worktrees
  // through the main checkout; committing them would make one user's grant repository policy.
  ".goal-loop/approvals.md",
  ".goal-loop/diagnostics/",
  // Tool-error and warning issue logs consumed by the work-loop wake.
  ".goal-loop/issues/",
  // Legacy queue dir left by older builds stays ignored; the queue itself is gone.
  ".goal-loop/loop/",
  ".goal-loop/handoff-*.md",
  ".goal-loop/coordinator/*.lock",
  ".goal-loop/coordinator/.claim-lock-file",
  ".goal-loop/coordinator/.merge-lock-file",
  ".goal-loop/coordinator/.claim-lock/",
  ".goal-loop/coordinator/.merge-lock/",
  ".goal-loop/coordinator/.state-stash.*",
  ".goal-loop/coordinator/.state.*",
  ".goal-loop/coordinator/state.json",
  // Per-project flow selection is runtime state, never tracked coordinator policy.
  ".goal-loop/coordinator/work-flow.json",
  // Append-only advancement ledger, its archived half and its compact scratch file.
  ".goal-loop/coordinator/advancement.jsonl",
  ".goal-loop/coordinator/advancement.archive.jsonl",
  ".goal-loop/coordinator/advancement.jsonl.compact.tmp",
  // The workspace refresh's hash manifest changes whenever a generated file is refreshed:
  // runtime state, never source.
  ".goal-loop/scaffold-manifest.json",
  // Previous content of refreshed scaffold files (the workspace refresh keeps a copy
  // before it replaces a legacy generated file): recovery state, never source.
  ".goal-loop/scaffold-backup/",
  // Repo-local forward usage observations and their private HTML report contain session-private data.
  ".goal-loop/usage/tracking.json",
  ".goal-loop/usage/tracking.json.lock",
  ".goal-loop/usage/.tracking.json.tmp-*",
  ".goal-loop/usage/report.html", ".goal-loop/usage/.report.html.tmp-*",
]

interface StartupOptions {
  /** Absolute project root. */
  readonly projectRoot: string
  /** Absolute plugin root, if known (for coordinator bin resolution context; not written). */
  readonly pluginRoot?: string
  /** Create the first commit when HEAD is unborn (set only when this run initialized the repository). */
  readonly initialCommit?: boolean
}

/**
 * Ensure runtime directories exist (idempotent). Does not create or overwrite learnings/state files.
 * Returns relative paths created vs already present.
 */
export function ensureGoalRuntimeLayout(projectRoot: string, notes: string[] = []): { created: string[]; existing: string[] } {
  const created: string[] = []
  const existing: string[] = []
  const runtimeDir = join(projectRoot, ".goal-loop")
  ensureDir(projectRoot, runtimeDir, ".goal-loop", created, existing, notes)
  return { created, existing }
}

/** Ensure coordinator/workplace layout (create-if-missing, never overwrite). */
function ensureCoordinatorWorkplaceLayout(projectRoot: string, created: string[], existing: string[], notes: string[] = []): void {
  const coordDir = join(projectRoot, ".goal-loop", "coordinator")
  const worktreeDir = join(projectRoot, "worktree")
  ensureDir(projectRoot, coordDir, ".goal-loop/coordinator", created, existing, notes)
  ensureDir(projectRoot, worktreeDir, "worktree", created, existing, notes)
  ensureFile(projectRoot, join(coordDir, "config.json"), ".goal-loop/coordinator/config.json", JSON.stringify({ devBranch: "dev", worktreeDir: "worktree" }), created, existing, notes)
  ensureFile(projectRoot, join(coordDir, "state.json"), ".goal-loop/coordinator/state.json", JSON.stringify({ version: 1, leases: {}, mergeLock: null }), created, existing, notes)
}

/** Seed workflow docs/templates only if absent. Never overwrites. */
export function ensureWorkflowDocs(projectRoot: string, notes: string[] = []): { created: string[]; existing: string[] } {
  const created: string[] = []
  const existing: string[] = []
  ensureFile(projectRoot, join(projectRoot, "SPEC.md"), "SPEC.md", specTemplate(), created, existing, notes)
  // Seed docs/README.md (and docs/ dir) as a lightweight index/maintenance note.
  const docsDir = join(projectRoot, "docs")
  ensureDir(projectRoot, docsDir, "docs/", created, existing, notes)
  ensureFile(projectRoot, join(docsDir, "README.md"), "docs/README.md", docsReadmeTemplate(), created, existing, notes)
  ensureFile(projectRoot, join(projectRoot, "MAINTAINER.md"), "MAINTAINER.md", maintainerTemplate(), created, existing, notes)
  ensureFile(projectRoot, join(projectRoot, "IDEAS.md"), "IDEAS.md", ideasTemplate(), created, existing, notes)
  return { created, existing }
}

export interface MaintenanceScaffoldResult {
  readonly created: string[]
  readonly existing: string[]
  readonly notes: string[]
}

/** Read a package.json `scripts.check` if present. Never throws; a proved-absent file stays
 * silent, any other failure traces in `notes` (the fallback command must not pass as proved) --
 * including a present-but-unusable check, which must not read as a proved absence. */
function packageCheckScript(projectRoot: string, notes: string[]): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"))
    const check = isRecord(parsed) && isRecord(parsed.scripts) ? parsed.scripts.check : undefined
    if (typeof check === "string" ? !check.trim() : check !== undefined) notes.push(`package.json: scripts.check is not a usable command (${JSON.stringify(check)}), check command unknown; assuming no scripts.check`)
    return typeof check === "string" ? check : undefined
  } catch (error) {
    if (!provesAbsence(error)) notes.push(`package.json: could not be read, check command unknown (${errorSignature(error)}); assuming no scripts.check`)
    return undefined
  }
}

/** The maintenance boundary-check script wired into a project's package.json. */
export const BOUNDARY_CHECK_SCRIPT_KEY = "check:boundaries"
export const BOUNDARY_CHECK_SCRIPT_VALUE = "node script/check-boundaries.mjs"

/** Detect the indent unit a JSON text uses for its first level. Defaults to two spaces. */
function detectJsonIndent(text: string): string {
  return text.match(/\n(\t+)"/)?.[1] ?? text.match(/\n( +)"/)?.[1] ?? "  "
}

/**
 * Insert one `scripts.<key>` entry into package.json text without reformatting the rest of the file:
 * only the new line (and the bytes touching its insertion point) change; every other byte is preserved.
 */
function insertScriptEntry(text: string, key: string, value: string): string {
  const indent = detectJsonIndent(text)
  const child = indent + indent
  const line = `${JSON.stringify(key)}: ${JSON.stringify(value)}`
  const scripts = /"scripts"\s*:\s*\{/.exec(text)
  if (scripts && scripts.index !== undefined) {
    const open = scripts.index + scripts[0].length
    const after = text.slice(open)
    const empty = /^(\s*)\}/.exec(after)
    if (empty) return text.slice(0, open) + `\n${child}${line}\n${indent}` + after.slice(empty[0].length - 1)
    return text.slice(0, open) + `\n${child}${line},` + after
  }
  const close = text.lastIndexOf("}")
  if (close === -1) return text
  const head = text.slice(0, close).replace(/\s+$/, "")
  const tail = text.slice(close)
  const sep = head.endsWith("{") ? "\n" : ",\n"
  return `${head}${sep}${indent}"scripts": {\n${child}${line}\n${indent}}\n${tail}`
}

/** Add the boundary starter without clobbering an existing script; invalid shapes are traced and preserved. */
function ensurePackageCheckScript(projectRoot: string, notes: string[]): "added" | "present" | "missing" | "failed" {
  const path = join(projectRoot, "package.json")
  try {
    const original = readFileSync(path, "utf8")
    const parsed: unknown = JSON.parse(original)
    if (!isRecord(parsed)) throw new Error("package.json has invalid shape: expected a JSON object")
    if (parsed.scripts !== undefined && !isRecord(parsed.scripts)) throw new Error('package.json has invalid shape: "scripts" must be an object')
    const scripts = (parsed.scripts ?? {}) as Record<string, unknown>
    const boundaryCheck = scripts[BOUNDARY_CHECK_SCRIPT_KEY]
    if (boundaryCheck !== undefined && (typeof boundaryCheck !== "string" || !boundaryCheck.trim())) throw new Error("package.json has invalid shape: scripts.check:boundaries must be a non-empty string")
    if (typeof boundaryCheck === "string") return "present"
    const updated = insertScriptEntry(original, BOUNDARY_CHECK_SCRIPT_KEY, BOUNDARY_CHECK_SCRIPT_VALUE)
    const verify: unknown = JSON.parse(updated)
    if (!isRecord(verify) || typeof (verify.scripts as Record<string, unknown> | undefined)?.[BOUNDARY_CHECK_SCRIPT_KEY] !== "string") return "missing"
    // Checked right before the write: a symlinked package.json must not be written through,
    // while an unreadable one keeps its own "could not be read" trace from above.
    const containmentError = workspaceContainmentError(projectRoot, [path])
    if (containmentError !== undefined) {
      notes.push(`package.json: ${containmentError}; scripts.check:boundaries not added`)
      return "failed"
    }
    writeFileSync(path, updated, "utf8")
    return "added"
  } catch (error) {
    // Only a proved-absent package.json stays silent (an `existsSync` pre-check would read a
    // presence-unknown file as missing); any other failure is traced, file unchanged.
    if (provesAbsence(error)) return "missing"
    notes.push(`package.json: could not be read or updated (${errorSignature(error)}), scripts.check:boundaries not added`)
    return "failed"
  }
}

/**
 * Keep exactly one balanced maintenance pointer block in AGENTS.md. A proved-absent file is
 * created with the same atomic write as every other scaffold file; an existing one is only
 * appended to or repaired, never rewritten from an empty read.
 */
function ensureAgentsPointer(projectRoot: string, agentsPath: string, checkCommand: string, created: string[], existing: string[], notes: string[]): void {
  if (pathPresence(agentsPath) === "absent") {
    ensureFile(projectRoot, agentsPath, "AGENTS.md", maintenancePointerBlock(checkCommand), created, existing, notes)
  } else {
    let agents: string | undefined
    try {
      agents = readFileSync(agentsPath, "utf8")
    } catch (error) {
      // An unreadable file must never be rewritten from an empty read; only the probe may prove absence.
      notes.push(`AGENTS.md: could not be read (${errorSignature(error)}), left unchanged`)
    }
    if (agents === undefined) {
      existing.push("AGENTS.md")
    } else {
      const start = agents.indexOf(MAINTENANCE_START_MARKER)
      const end = agents.indexOf(MAINTENANCE_END_MARKER)
      if (start !== -1 && end > start) {
        existing.push("AGENTS.md")
      } else {
        // Lone or reversed markers are an unbalanced block: strip them all, then append one fresh pair.
        const marked = start !== -1 || end !== -1
        const containmentError = workspaceContainmentError(projectRoot, [agentsPath])
        if (containmentError !== undefined) {
          notes.push(`AGENTS.md: ${containmentError}; left untouched`)
          existing.push("AGENTS.md")
          return
        }
        const base = (marked ? agents.replaceAll(MAINTENANCE_START_MARKER, "").replaceAll(MAINTENANCE_END_MARKER, "") : agents).replace(/\s+$/, "")
        const prefix = base.length === 0 ? "" : base.endsWith("\n") ? "\n" : "\n\n"
        writeFileSync(agentsPath, `${base}${prefix}${maintenancePointerBlock(checkCommand)}\n`, "utf8")
        existing.push("AGENTS.md")
        notes.push(marked ? "AGENTS.md: repaired unbalanced maintenance pointer" : "AGENTS.md: appended maintenance pointer")
      }
    }
  }
}

/** Package managers a project's own scripts run under, in lockfile-detection order: the manager
 * that wrote the lockfile owns `run`. No lockfile reads as npm, which every JS project has.
 * The same order as the work belt's detection, so one project's pointer and belt name one runner. */
const CHECK_PACKAGE_MANAGERS: ReadonlyArray<readonly [string, string]> = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
]

/** The package manager that runs this project's scripts: its lockfile names it, npm otherwise. */
const checkPackageManager = (projectRoot: string): string =>
  CHECK_PACKAGE_MANAGERS.find(([lockfile]) => pathPresence(join(projectRoot, lockfile)) === "present")?.[1] ?? "npm"

/** The check command the AGENTS.md pointer names: the project's own `check` script under the
 * project's package manager when it reads as a usable command, else the boundary starter. */
export function maintenanceCheckCommand(projectRoot: string, notes: string[] = []): string {
  return packageCheckScript(projectRoot, notes) ? `${checkPackageManager(projectRoot)} run check` : "node script/check-boundaries.mjs"
}

/**
 * Seed the reusable maintenance scaffold: GLOSSARY.md, CONVENTIONS.md, the starter ADR, the
 * cross-stack boundary-check script, an AGENTS.md pointer block, and a package.json check script when
 * one is missing. Idempotent, best-effort, never overwrites existing files or an existing check script.
 */
export function ensureMaintenanceScaffold(projectRoot: string): MaintenanceScaffoldResult {
  const created: string[] = []
  const existing: string[] = []
  const notes: string[] = []

  ensureFile(projectRoot, join(projectRoot, "GLOSSARY.md"), "GLOSSARY.md", glossaryTemplate(), created, existing, notes)
  ensureFile(projectRoot, join(projectRoot, "CONVENTIONS.md"), "CONVENTIONS.md", conventionsTemplate(), created, existing, notes)
  ensureFile(projectRoot, join(projectRoot, "docs/adr/0001-vertical-slice-boundaries.md"), "docs/adr/0001-vertical-slice-boundaries.md", adrVerticalSliceTemplate(), created, existing, notes)
  ensureFile(projectRoot, join(projectRoot, "script/check-boundaries.mjs"), "script/check-boundaries.mjs", boundaryCheckTemplate(), created, existing, notes)
  ensureFile(projectRoot, join(projectRoot, STANDING_APPROVALS_REL), STANDING_APPROVALS_REL, STANDING_APPROVALS_TEMPLATE, created, existing, notes)

  const checkCommand = maintenanceCheckCommand(projectRoot, notes)
  ensureAgentsPointer(projectRoot, join(projectRoot, "AGENTS.md"), checkCommand, created, existing, notes)

  const checkState = ensurePackageCheckScript(projectRoot, notes)
  if (checkState === "added") {
    created.push("package.json")
    notes.push("package.json: added scripts.check:boundaries")
  } else if (checkState === "present" || checkState === "failed") {
    existing.push("package.json")
  }
  return { created, existing, notes }
}

/**
 * Docs blueprint shared by git and runtime-only startup: workflow docs, the
 * maintenance scaffold, and runtime gitignore rules. Idempotent, never overwrites;
 * the maintenance scaffold stays best-effort so its failure blocks nothing else.
 */
function seedDocsBlueprint(projectRoot: string, created: string[], existing: string[], notes: string[]): void {
  const docs = ensureWorkflowDocs(projectRoot, notes)
  created.push(...docs.created)
  existing.push(...docs.existing)

  try {
    const maintenance = ensureMaintenanceScaffold(projectRoot)
    created.push(...maintenance.created)
    existing.push(...maintenance.existing)
    notes.push(...maintenance.notes)
  } catch (error) {
    notes.push(`maintenance scaffold error: ${errorSignature(error)}`)
  }

  const gi = appendGitignoreRules(projectRoot, RUNTIME_GITIGNORE_RULES, notes)
  // `created` means the path itself was created this run; an existing .gitignore that only
  // gained lines stays in `existing`.
  if (gi.added.length > 0) {
    const bucket = gi.created ? created : existing
    bucket.push(".gitignore")
    notes.push(`gitignore: added ${gi.added.join(", ")}`)
  } else {
    existing.push(".gitignore")
  }
}

/**
 * Provision the full startup scaffold for a git repository. Idempotent, never overwrites user content.
 * Safe to call on every bootstrap/run.
 */
export function ensureGitRepoStartup(options: StartupOptions): WorkflowLayoutResult {
  const { projectRoot } = options
  const created: string[] = []
  const existing: string[] = []
  const notes: string[] = []
  try {
    if (pathPresence(join(projectRoot, ".git")) === "absent") {
      return { created: [], existing: [], notes: ["not a git repository"] }
    }
    // Seed the coordinator workplace layout in every git repo (the safety backbone:
    // leases, worktrees, merge gate). Create-if-missing only.
    ensureCoordinatorWorkplaceLayout(projectRoot, created, existing, notes)

    const runtime = ensureGoalRuntimeLayout(projectRoot, notes)
    created.push(...runtime.created)
    existing.push(...runtime.existing)

    // Seed docs and the runtime .gitignore before any first commit, so runtime state
    // (learnings, leases, the loop queue) never enters the initial snapshot.
    seedDocsBlueprint(projectRoot, created, existing, notes)

    // A repository this run initialized has no HEAD yet; the first commit makes the
    // integration branch and worktrees possible before an agent starts.
    if (options.initialCommit) notes.push(...ensureInitialCommit(projectRoot).notes)

    // Create the `dev` integration branch at HEAD when missing; never switch/rename/move refs.
    const devBranch = ensureIntegrationBranch(projectRoot, notes)
    if (devBranch !== undefined && devBranch !== "unknown") created.push(`.git/refs/heads/${devBranch}`)
  } catch (error) {
    notes.push(`startup scaffold error: ${errorSignature(error)}`)
  }
  return { created, existing, notes }
}

/**
 * Provision startup outside a git repo: the coordinator workplace layout (config, state and
 * `worktree/`, so the project is ready the moment it becomes a repository), runtime dirs
 * plus the full docs blueprint. Only the `dev` branch waits for a real repository: a branch
 * needs a commit to point at.
 */
export function ensureRuntimeOnlyStartup(options: Pick<StartupOptions, "projectRoot" | "pluginRoot">): WorkflowLayoutResult {
  const { projectRoot } = options
  const created: string[] = []
  const existing: string[] = []
  const notes: string[] = ["not a git repository: seeded the coordinator workplace, runtime dirs and docs blueprint; the dev branch waits for git"]
  try {
    ensureCoordinatorWorkplaceLayout(projectRoot, created, existing, notes)
    const runtime = ensureGoalRuntimeLayout(projectRoot, notes)
    created.push(...runtime.created)
    existing.push(...runtime.existing)
    seedDocsBlueprint(projectRoot, created, existing, notes)
  } catch (error) {
    notes.push(`runtime startup error: ${errorSignature(error)}`)
  }
  return { created, existing, notes }
}

/**
 * The scaffold files the workspace generator owns, with their current templates, for the
 * workspace refresh in `workspace-refresh.ts`. `SPEC.md` is the project's own authority
 * document: a legacy copy is adopted as-is instead of being replaced by the starter.
 */
export function scaffoldManagedFiles(): readonly ManagedFile[] {
  return [
    { rel: "SPEC.md", read: () => Buffer.from(specTemplate()), legacy: "adopt" },
    { rel: "docs/README.md", read: () => Buffer.from(docsReadmeTemplate()), legacy: "refresh" },
    { rel: "MAINTAINER.md", read: () => Buffer.from(maintainerTemplate()), legacy: "refresh" },
    { rel: "IDEAS.md", read: () => Buffer.from(ideasTemplate()), legacy: "refresh" },
    { rel: "GLOSSARY.md", read: () => Buffer.from(glossaryTemplate()), legacy: "refresh" },
    { rel: "CONVENTIONS.md", read: () => Buffer.from(conventionsTemplate()), legacy: "refresh" },
    { rel: "docs/adr/0001-vertical-slice-boundaries.md", read: () => Buffer.from(adrVerticalSliceTemplate()), legacy: "refresh" },
    { rel: "script/check-boundaries.mjs", read: () => Buffer.from(boundaryCheckTemplate()), legacy: "adopt" },
  ]
}

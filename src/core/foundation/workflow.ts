/**
 * Startup workflow scaffold: templates and layout logic for first-run / re-run bootstrap.
 *
 * Pure layout decisions and template content live here; all fs writes are intentional, idempotent,
 * and never overwrite existing user content. Callers wire this from bootstrap/setup entrypoints.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { branchExists, findRepository, headShaState } from "../coordinator/git.ts"
import { isRecord } from "../coordinator/wire.ts"
import { migrateLegacyTermDir } from "./legacy-term-migration.ts"
import { pathPresence, presentOrUnknown, provesAbsence } from "./presence.ts"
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
3. **Implement & verify:** make the change, run the checks/tests the acceptance requires, and capture fresh evidence.
4. **Submit:** commit with a clear message and submit the work for integration/review.
5. **Merge/land:** only the designated integration/merge step lands changes on the target branch after required checks pass. "Done" means landed (or submitted per your process), not just edited locally.

## Handoff
- Leave a short note of what changed, how it was verified, and anything unfinished or risky for the next person.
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

## Boundary enforcement per stack
Wire the real tool for the detected stack; \`script/check-boundaries.mjs\` prints the exact next step.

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
\`script/check-boundaries.mjs\` prints the wiring for the detected stack.

## Consequences
- Slices stay independently changeable and testable.
- A new cross-boundary dependency requires an explicit, reviewable public export.
- New behavior gets a new file and export rather than growing an existing module.
`
}

/** Cross-stack boundary-check starter: no-ops when no stack is inferred, prints how to wire the tool. */
export function boundaryCheckTemplate(): string {
  return `#!/usr/bin/env node
/**
 * Boundary-check starter (goal-loop maintenance scaffold).
 *
 * No-ops cleanly when it cannot infer a stack and prints how to wire the real boundary tool.
 * Replace the TODO at the end with the real check once the stack is known.
 *
 * Run: node script/check-boundaries.mjs   (or: bun script/check-boundaries.mjs)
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
if (stack !== "content") {
  process.stdout.write("Boundary rule: app -> features -> shared; cross-feature imports only through index.ts.\\n");
  process.stdout.write("This is a starter: wire the real tool above, then replace this no-op.\\n");
}

// TODO: run the real boundary check and exit non-zero on a violation.
process.exit(0);
`
}

/** Marked AGENTS.md pointer to the maintenance docs. Appended only when the markers are absent. */
export function maintenancePointerBlock(checkCommand: string): string {
  return `<!-- goal-loop:maintenance:start -->
## Maintenance scaffold (goal-loop)

Read these before changing behavior:
- \`GLOSSARY.md\` — canonical names; map the user's word to the canonical term and append new terms.
- \`CONVENTIONS.md\` — hard rules (no silent renames, new behavior = new file + export, one-way imports).
- \`docs/adr/\` — architecture decisions; start with \`0001-vertical-slice-boundaries.md\`.
- Check command: \`${checkCommand}\`.
<!-- goal-loop:maintenance:end -->`
}

export const MAINTENANCE_START_MARKER = "<!-- goal-loop:maintenance:start -->"
export const MAINTENANCE_END_MARKER = "<!-- goal-loop:maintenance:end -->"

function ensureDir(dir: string, rel: string, created: string[], existing: string[]): void {
  if (pathPresence(dir) !== "absent") {
    existing.push(rel)
    return
  }
  mkdirSync(dir, { recursive: true })
  created.push(rel)
}

function ensureFile(path: string, rel: string, content: string, created: string[], existing: string[]): void {
  if (pathPresence(path) !== "absent") {
    existing.push(rel)
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  try {
    // `wx` is the atomic backstop: a file created between the probe and here still wins.
    writeFileSync(path, content.endsWith("\n") ? content : `${content}\n`, { encoding: "utf8", flag: "wx" })
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "EEXIST") {
      existing.push(rel)
      return
    }
    throw error
  }
  created.push(rel)
}

/** Append missing gitignore lines (exact trimmed-line match). Never removes existing lines. */
export function appendGitignoreRules(projectRoot: string, wanted: readonly string[], notes?: string[]): { created: boolean; added: string[]; existed: boolean } {
  const gitignorePath = join(projectRoot, ".gitignore")
  let existed = false
  let content = ""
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
      notes?.push(`.gitignore: could not be read (${String(error)}), left unchanged`)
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

/** Runtime/state gitignore rules that must stay untracked (the /loop queue, one-shot handoff notes, journals). Tracked workflow docs are never added here. */
export const RUNTIME_GITIGNORE_RULES: readonly string[] = [
  "worktree/",
  // Legacy: worktrees left by pre-migration leases stay ignored until migrate-worktree-dir moves them.
  "worktrees/",
  ".goal-loop/learnings.jsonl",
  ".goal-loop/diagnostics/",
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
  // Append-only advancement ledger, its archived half and its compact scratch file.
  ".goal-loop/coordinator/advancement.jsonl",
  ".goal-loop/coordinator/advancement.archive.jsonl",
  ".goal-loop/coordinator/advancement.jsonl.compact.tmp",
]

interface StartupOptions {
  /** Absolute project root. */
  readonly projectRoot: string
  /** Absolute plugin root, if known (for coordinator bin resolution context; not written). */
  readonly pluginRoot?: string
  /** Learning log path from config (relative to project root or absolute); used to ensure its runtime dir exists. */
  readonly learningPath?: string
}

/**
 * Ensure goal runtime directories exist (idempotent). Does not create or overwrite learnings/state files.
 * Returns relative paths created vs already present.
 */
export function ensureGoalRuntimeLayout(projectRoot: string, learningPath?: string): { created: string[]; existing: string[] } {
  const created: string[] = []
  const existing: string[] = []
  const runtimeDir = join(projectRoot, ".goal-loop")
  ensureDir(runtimeDir, ".goal-loop", created, existing)
  if (learningPath?.trim()) {
    const abs = isAbsolute(learningPath) ? learningPath : resolve(projectRoot, learningPath)
    // Ensure the parent directory of the configured learning file exists (may differ from default).
    const parent = dirname(abs)
    const rel = relative(resolve(projectRoot), parent)
    if (rel.startsWith("..")) {
      // A sibling like /p/proj-other is outside /p/proj, not a prefix match: report the absolute path.
      if (pathPresence(parent) !== "absent") existing.push(parent)
      else {
        mkdirSync(parent, { recursive: true })
        created.push(parent)
      }
    } else if (rel !== ".goal-loop" && rel !== "") {
      ensureDir(parent, rel, created, existing)
    }
  }
  return { created, existing }
}

/** Ensure coordinator/workplace layout (create-if-missing, never overwrite). */
function ensureCoordinatorWorkplaceLayout(projectRoot: string, created: string[], existing: string[]): void {
  const coordDir = join(projectRoot, ".goal-loop", "coordinator")
  const worktreeDir = join(projectRoot, "worktree")
  ensureDir(coordDir, ".goal-loop/coordinator", created, existing)
  ensureDir(worktreeDir, "worktree", created, existing)
  ensureFile(join(coordDir, "config.json"), ".goal-loop/coordinator/config.json", JSON.stringify({ devBranch: "dev", worktreeDir: "worktree" }), created, existing)
  ensureFile(join(coordDir, "state.json"), ".goal-loop/coordinator/state.json", JSON.stringify({ version: 1, leases: {}, mergeLock: null }), created, existing)
}

/** `devBranch` from `.goal-loop/coordinator/config.json`: `dev` when absent or unnamed, `undefined`
 * when present but unreadable/malformed/invalid — the configured branch is unknown, and
 * creating the default ref beside it would prove nothing. */
function coordinatorDevBranch(projectRoot: string, notes: string[]): string | undefined {
  try {
    const config: unknown = JSON.parse(readFileSync(join(projectRoot, ".goal-loop", "coordinator", "config.json"), "utf8"))
    // A non-object root, or a present-but-invalid devBranch, has no usable branch to read:
    // trace it like the malformed case below and create nothing, instead of the default `dev`.
    const record = isRecord(config) ? config : undefined
    if (!record || ("devBranch" in record && !(typeof record.devBranch === "string" && record.devBranch.trim()))) {
      const shapeError = new Error(record ? "devBranch has invalid shape: expected a non-empty string" : "coordinator config has invalid shape: expected a JSON object")
      notes.push(`.goal-loop/coordinator/config.json: has invalid shape (${String(shapeError)}), integration branch unknown; creating none`)
      return undefined
    }
    if (typeof record.devBranch === "string" && record.devBranch.trim()) return record.devBranch.trim()
  } catch (error) {
    // A missing config is the ordinary plain-repo case and stays silent. Any other failure
    // leaves a trace and creates no branch: the configured branch may have been something else.
    if (!provesAbsence(error)) {
      notes.push(`.goal-loop/coordinator/config.json: could not be read (${String(error)}), integration branch unknown; creating none`)
      return undefined
    }
  }
  return "dev"
}

/**
 * Whether `branch` is a legal git branch name before it is joined under `refs/heads`. Mirrors
 * `git check-ref-format`: no control/space characters, no `..`, `@{`, `//`, `\`, and no path
 * component that starts with `.` or ends with `.`/`.lock`. A configured name like `../../x`
 * would otherwise escape the refs tree.
 */
function isValidBranchName(branch: string): boolean {
  if (branch.length === 0 || branch === "@" || branch.startsWith("-") || branch.endsWith("/")) return false
  if (/[~^:?*\[\]\\\s\x00-\x1f\x7f]/.test(branch) || branch.includes("..") || branch.includes("@{") || branch.includes("//")) return false
  return branch.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"))
}

/**
 * Create `branch` at current HEAD if it does not exist. Never switches branches, renames `main`, moves an
 * existing ref, or overwrites anything. No commits yet (proved-none HEAD) creates nothing silently; an
 * unreadable HEAD or commondir traces a note instead. Returns whether the branch was created.
 */
function ensureGitBranch(projectRoot: string, branch: string, notes?: string[]): boolean {
  const repository = findRepository(projectRoot)
  if (!repository) return false
  if (!isValidBranchName(branch)) {
    notes?.push(`git: ${JSON.stringify(branch)} is not a legal branch name; creating none`)
    return false
  }
  const gitDir = repository.gitDir
  if (branchExists(gitDir, branch)) return false
  const head = headShaState(gitDir)
  if (head.kind === "unknown") notes?.push(`git: HEAD could not be read, ${branch} branch unknown; creating none`)
  if (head.kind !== "sha") return false
  const sha = head.sha
  // Branches live in the shared (common) git dir, not a linked worktree's own git dir.
  let refsRoot = gitDir
  try {
    const common = readFileSync(join(gitDir, "commondir"), "utf8").trim()
    if (common) refsRoot = resolve(gitDir, common); else if (basename(dirname(gitDir)) === "worktrees") { notes?.push(`git: commondir empty, shared refs root unknown; ${branch} branch not created`); return false }
  } catch (error) {
    // Only a proved-absent commondir is the ordinary checkout; an unreadable one leaves the shared refs root unknown.
    if (!provesAbsence(error)) { notes?.push(`git: commondir could not be read, shared refs root unknown; ${branch} branch not created`); return false }
  }
  const refPath = join(refsRoot, "refs", "heads", ...branch.split("/"))
  mkdirSync(dirname(refPath), { recursive: true })
  writeFileSync(refPath, `${sha}\n`, { flag: "wx" }) // `wx`: never clobber an existing ref
  return true
}

/** Seed workflow docs/templates only if absent. Never overwrites. */
export function ensureWorkflowDocs(projectRoot: string): { created: string[]; existing: string[] } {
  const created: string[] = []
  const existing: string[] = []
  ensureFile(join(projectRoot, "SPEC.md"), "SPEC.md", specTemplate(), created, existing)
  // Seed docs/README.md (and docs/ dir) as a lightweight index/maintenance note.
  const docsDir = join(projectRoot, "docs")
  ensureDir(docsDir, "docs/", created, existing)
  ensureFile(join(docsDir, "README.md"), "docs/README.md", docsReadmeTemplate(), created, existing)
  ensureFile(join(projectRoot, "MAINTAINER.md"), "MAINTAINER.md", maintainerTemplate(), created, existing)
  return { created, existing }
}

export interface MaintenanceScaffoldResult {
  readonly created: string[]
  readonly existing: string[]
  readonly notes: string[]
}

/** The package runner implied by `packageManager` (corepack's `<name>@<version>`), defaulting to npm. */
function packageRunner(record: Record<string, unknown> | undefined): string {
  const declared = record && typeof record.packageManager === "string" ? record.packageManager.trim() : ""
  return declared.split("@")[0]?.trim() || "npm"
}

/** Read a package.json `scripts.check` if present, plus the runner that invokes it. Never throws; a
 * proved-absent file stays silent, any other failure traces in `notes` (the fallback command must not
 * pass as proved) -- including a present-but-unusable check, which must not read as a proved absence. */
function packageCheckScript(projectRoot: string, notes: string[]): { check: string; runner: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"))
    const record = isRecord(parsed) ? parsed : undefined
    const check = record && isRecord(record.scripts) ? record.scripts.check : undefined
    if (typeof check === "string" ? !check.trim() : check !== undefined) notes.push(`package.json: scripts.check is not a usable command (${JSON.stringify(check)}), check command unknown; assuming no scripts.check`)
    return typeof check === "string" ? { check, runner: packageRunner(record) } : undefined
  } catch (error) {
    if (!provesAbsence(error)) notes.push(`package.json: could not be read, check command unknown (${String(error)}); assuming no scripts.check`)
    return undefined
  }
}

/** The maintenance boundary-check script wired into a project's package.json. */
export const BOUNDARY_CHECK_SCRIPT_KEY = "check:boundaries"
export const BOUNDARY_CHECK_SCRIPT_VALUE = "node script/check-boundaries.mjs"

/** Detect the indent unit a JSON text uses for its first level. Defaults to two spaces. */
function detectJsonIndent(text: string): string {
  const tab = text.match(/\n(\t+)"/)
  if (tab) return "\t"
  const spaces = text.match(/\n( +)"/)
  return spaces?.[1] ?? "  "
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

/**
 * Add a `scripts.check:boundaries` starter only when a package.json exists and has no such script; never clobbers an existing script or reformats the file, and shape-invalid roots/`scripts` throw into the traced failure below instead of being silently skipped or shadowed by a duplicate key. The conventional `check` name is left alone (the starter exits 0 until wired, so it must not masquerade as the real check).
 */
function ensurePackageCheckScript(projectRoot: string, notes: string[]): "added" | "present" | "missing" | "failed" {
  const path = join(projectRoot, "package.json")
  try {
    const original = readFileSync(path, "utf8")
    const parsed: unknown = JSON.parse(original)
    if (!isRecord(parsed)) throw new Error("package.json has invalid shape: expected a JSON object")
    if (parsed.scripts !== undefined && !isRecord(parsed.scripts)) throw new Error('package.json has invalid shape: "scripts" must be an object')
    const scripts = (parsed.scripts ?? {}) as Record<string, unknown>
    if (typeof scripts[BOUNDARY_CHECK_SCRIPT_KEY] === "string") return "present"
    const updated = insertScriptEntry(original, BOUNDARY_CHECK_SCRIPT_KEY, BOUNDARY_CHECK_SCRIPT_VALUE)
    const verify: unknown = JSON.parse(updated)
    if (!isRecord(verify) || typeof (verify.scripts as Record<string, unknown> | undefined)?.[BOUNDARY_CHECK_SCRIPT_KEY] !== "string") return "missing"
    writeFileSync(path, updated, "utf8")
    return "added"
  } catch (error) {
    // Only a proved-absent package.json stays silent (an `existsSync` pre-check would read a
    // presence-unknown file as missing); any other failure is traced, file unchanged.
    if (provesAbsence(error)) return "missing"
    notes.push(`package.json: could not be read or updated (${String(error)}), scripts.check:boundaries not added`)
    return "failed"
  }
}

/**
 * Keep exactly one balanced maintenance pointer block in AGENTS.md. A proved-absent file is
 * created with the same atomic write as every other scaffold file; an existing one is only
 * appended to or repaired, never rewritten from an empty read. A reversed pair of markers is
 * as unbalanced as a lone one.
 */
function ensureAgentsPointer(agentsPath: string, checkCommand: string, created: string[], existing: string[], notes: string[]): void {
  if (pathPresence(agentsPath) === "absent") {
    ensureFile(agentsPath, "AGENTS.md", maintenancePointerBlock(checkCommand), created, existing)
    return
  }
  let agents: string
  try {
    agents = readFileSync(agentsPath, "utf8")
  } catch (error) {
    // Treating an unreadable file as empty would rewrite AGENTS.md with only the pointer
    // block and destroy its contents. `existsSync` would misread a presence-unknown file as
    // absent and take exactly that destructive path, so only the probe above may prove absence.
    existing.push("AGENTS.md")
    notes.push(`AGENTS.md: could not be read (${String(error)}), left unchanged`)
    return
  }
  const start = agents.indexOf(MAINTENANCE_START_MARKER)
  const end = agents.indexOf(MAINTENANCE_END_MARKER)
  const starts = agents.split(MAINTENANCE_START_MARKER).length - 1
  const ends = agents.split(MAINTENANCE_END_MARKER).length - 1
  if (starts === 1 && ends === 1 && start < end) {
    existing.push("AGENTS.md")
    return
  }
  // Lone, reversed or duplicated markers are an unbalanced block: strip every marker
  // before appending exactly one fresh, balanced pair.
  const hadMarker = starts + ends > 0
  let base = agents
  if (hadMarker) {
    base = base.replaceAll(MAINTENANCE_START_MARKER, "").replaceAll(MAINTENANCE_END_MARKER, "").replace(/\s+$/, "")
  }
  const prefix = base.length === 0 ? "" : base.endsWith("\n") ? "\n" : "\n\n"
  writeFileSync(agentsPath, `${base}${prefix}${maintenancePointerBlock(checkCommand)}\n`, "utf8")
  existing.push("AGENTS.md")
  notes.push(hadMarker ? "AGENTS.md: repaired unbalanced maintenance pointer" : "AGENTS.md: appended maintenance pointer")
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

  ensureFile(join(projectRoot, "GLOSSARY.md"), "GLOSSARY.md", glossaryTemplate(), created, existing)
  ensureFile(join(projectRoot, "CONVENTIONS.md"), "CONVENTIONS.md", conventionsTemplate(), created, existing)
  ensureFile(join(projectRoot, "docs/adr/0001-vertical-slice-boundaries.md"), "docs/adr/0001-vertical-slice-boundaries.md", adrVerticalSliceTemplate(), created, existing)
  ensureFile(join(projectRoot, "script/check-boundaries.mjs"), "script/check-boundaries.mjs", boundaryCheckTemplate(), created, existing)

  const pkgCheck = packageCheckScript(projectRoot, notes)
  ensureAgentsPointer(join(projectRoot, "AGENTS.md"), pkgCheck ? `${pkgCheck.runner} run check` : "node script/check-boundaries.mjs", created, existing, notes)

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
  const docs = ensureWorkflowDocs(projectRoot)
  created.push(...docs.created)
  existing.push(...docs.existing)

  try {
    const maintenance = ensureMaintenanceScaffold(projectRoot)
    created.push(...maintenance.created)
    existing.push(...maintenance.existing)
    notes.push(...maintenance.notes)
  } catch (error) {
    notes.push(`maintenance scaffold error: ${String(error)}`)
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
  const { projectRoot, learningPath } = options
  const created: string[] = []
  const existing: string[] = []
  const notes: string[] = []
  try {
    if (pathPresence(join(projectRoot, ".git")) === "absent") {
      return { created: [], existing: [], notes: ["not a git repository"] }
    }
    // Seed the coordinator workplace layout in every git repo (the safety backbone:
    // leases, worktrees, merge gate). Create-if-missing only.
    ensureCoordinatorWorkplaceLayout(projectRoot, created, existing)

    // Create the `dev` integration branch at HEAD when missing; never switch/rename/move refs. No commits yet -> nothing to point at.
    const devBranch = coordinatorDevBranch(projectRoot, notes)
    if (devBranch !== undefined && ensureGitBranch(projectRoot, devBranch, notes)) {
      created.push(`.git/refs/heads/${devBranch}`)
      notes.push(`git: created ${devBranch} branch at HEAD`)
    }

    const runtime = ensureGoalRuntimeLayout(projectRoot, learningPath)
    created.push(...runtime.created)
    existing.push(...runtime.existing)

    seedDocsBlueprint(projectRoot, created, existing, notes)
  } catch (error) {
    notes.push(`startup scaffold error: ${String(error)}`)
  }
  return { created, existing, notes }
}

/**
 * Provision startup outside a git repo: the coordinator workplace layout (config, state and
 * `worktree/`, so the project is ready the moment it becomes a repository), goal runtime dirs
 * plus the full docs blueprint. Only the `dev` branch waits for a real repository: a branch
 * needs a commit to point at.
 */
export function ensureRuntimeOnlyStartup(options: Pick<StartupOptions, "projectRoot" | "learningPath" | "pluginRoot">): WorkflowLayoutResult {
  const { projectRoot, learningPath } = options
  const created: string[] = []
  const existing: string[] = []
  const notes: string[] = ["not a git repository: seeded the coordinator workplace, runtime dirs and docs blueprint; the dev branch waits for git"]
  try {
    ensureCoordinatorWorkplaceLayout(projectRoot, created, existing)
    const runtime = ensureGoalRuntimeLayout(projectRoot, learningPath)
    created.push(...runtime.created)
    existing.push(...runtime.existing)
    seedDocsBlueprint(projectRoot, created, existing, notes)
  } catch (error) {
    notes.push(`runtime startup error: ${String(error)}`)
  }
  return { created, existing, notes }
}

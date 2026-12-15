#!/usr/bin/env bun
/**
 * src-read lint: no new test may read a path under `src/` as text unless it is inventoried here.
 *
 * Behavioral tests import `src/`; source-text pins read it. The pins drifted in repeatedly (judge
 * harness wiring, command separation) because nothing stopped a new one: a rename, a dead branch,
 * or a comment could keep a text assertion green while the wiring it meant to guard moved or died.
 * This gate inventories every current test file that reads `src/` as text, classified per entry as
 * an allowed gate-style scan / data read, a kept pin with no behavioral equivalent (reason named),
 * or a pre-existing pin owned by the residual migration item. A new unlisted reader — or a stale
 * entry whose file no longer reads `src/` — fails `bun run check`.
 *
 * Detection is deliberately simple and file-level (see `fileReadsSrc`): import statements and
 * comments are stripped first so importing a module never counts, then a file counts when a read
 * call references a `src/` path on the same line, when a local directory walker is called on
 * `src/`, or when a candidate-dirs table containing `src/` is joined and probed. Pure helpers are
 * exported for unit tests; I/O lives in main(), which runs only when executed directly.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

export interface SrcReadEntry {
  /** Why this file may read `src/` as text (what class of read, and why no behavioral test replaces it). */
  readonly reason: string
  /** Owning backlog item id; shrink this inventory as that item migrates its files. */
  readonly owner: string
}

/** Every test file currently allowed to read `src/` as text, with its classification. */
export const SRC_READ_ALLOWLIST: Readonly<Record<string, SrcReadEntry>> = {
  // Allowed gate-style scans and data reads: the file reads src/ as a tree or as data, never to
  // assert on source semantics, so no behavioral replacement exists or is needed.
  "test/core/env-vars.test.ts": { reason: "gate scan: every GOAL_LOOP_* token anywhere under src/ must be documented", owner: "src-read-test-lint" },
  "test/core/structure.test.ts": { reason: "gate scan: source file size ratchet walks the src/ tree", owner: "src-read-test-lint" },
  "test/docs/docs-coverage.test.ts": { reason: "gate scan: env surface referenced in config.ts must be documented in docs/config.html", owner: "src-read-test-lint" },
  "test/docs/docs-line-refs.test.ts": { reason: "gate scan: SPEC/docs citations resolve into src/ files and must land on real lines", owner: "src-read-test-lint" },
  "test/docs/handwritten-readme-maps.test.ts": { reason: "data read: folder README maps that live under src/ are documentation content", owner: "src-read-test-lint" },
  "test/script/src-read-lint.test.ts": { reason: "the lint's own pinning test; its detector-shaped fixtures must not read as a new unlisted reader", owner: "src-read-test-lint" },
  "test/script/gate-diag-presence-probes.test.ts": { reason: "copied-CLI fixture: materializes the diag scripts' src import closure (todo-candidates.ts) into the scratch tree so the CLI reaches its git read; never asserts on source text", owner: "gate-diag-non-git-reports" },
  // The last kept pin from the migration items: the import graph is structural by design, not a
  // substring pin. The judge and goal-trigger pin suites are behavioral/docs-only now; their
  // mechanical absence invariants moved to script/gate/wiring-audit.ts.
  "test/plugin/command-separation.test.ts": { reason: "import-graph extractor over src/ surfaces (structural edges, not substring pins) plus behavioral registration capture", owner: "command-separation-source-pins" },
  // /loop retirement guards: the feature is deleted, so each file pins an absence no importable
  // behavior can cover. They disappear together with the remaining goal machinery.
  "test/plugin/loop-retired-engine.test.ts": { reason: "retired-module absence pin: packages/loop/src is gone and no src file imports it", owner: "retire-loop-stack" },
  "test/plugin/loop-retired-opencode.test.ts": { reason: "retired-wiring absence pin: setup/hooks/shared carry no queue entry points", owner: "retire-loop-stack" },
  "test/plugin/loop-queue-adapter.test.ts": { reason: "retired-module absence pin: the queue adapter is gone and setup no longer imports it", owner: "retire-loop-stack" },
  "test/plugin/loop-queue-cutover.test.ts": { reason: "retired RPC absence pin: the client contract carries no queue methods", owner: "retire-loop-stack" },
  "test/core/index-error-surface.test.ts": { reason: "retired-wiring absence pin: setup carries no update timers and the bare-loop handler is gone", owner: "retire-loop-stack" },
  "test/core/constants.test.ts": { reason: "retired-module absence pin: observes src/core/foundation/constants.ts is gone; a deleted module has no importable behavior to test", owner: "dead-export-leftovers-round2" },
  // The residual migration item's 5 files (name-fields, loop-admission-contract, headless-background,
  // legacy-loop-absent, tui-error-surface) left this inventory: reachable behavior is behavioral now,
  // and the mechanical absence/count invariants moved to the wiring-audit gate checks.
}

const READ_CALL = /\b(?:readFileSync|readFile|readRepo|read|existsSync)\s*\(/
const SRC_PATH = /(?:\.\.\/)*src\//
const SRC_SEGMENT = /["'`]src["'`]/

/**
 * Drop import/export-from statements line-wise (they start at a line's first token in these
 * files). A regex over the whole text instead would also eat prose between an `import(` call
 * in a test name and the next real `from "…"`, hiding genuine reads after it.
 */
function stripImports(text: string): string {
  const kept: string[] = []
  let inStatement = false
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!inStatement && (/^import\b/.test(trimmed) || /^export\s+(?:type\s+)?[{*]/.test(trimmed))) {
      inStatement = true
      if (/\bfrom\s*["'][^"']+["']/.test(line) || /^import\s*["']/.test(trimmed)) inStatement = false
      continue
    }
    if (inStatement) {
      if (/\bfrom\s*["'][^"']+["']/.test(line)) inStatement = false
      continue
    }
    kept.push(line)
  }
  return kept.join("\n")
}

/** Remove line/block comments while preserving string and template literal contents. */
function stripComments(src: string): string {
  let out = ""
  let mode: "code" | "line" | "block" | "string" | "template" = "code"
  let quote = ""
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    const next = src[i + 1] ?? ""
    if (mode === "code") {
      if (c === "/" && next === "/") { mode = "line"; i++; continue }
      if (c === "/" && next === "*") { mode = "block"; i++; continue }
      if (c === '"' || c === "'") { mode = "string"; quote = c; out += c; continue }
      if (c === "`") { mode = "template"; out += c; continue }
      out += c
    } else if (mode === "line") {
      if (c === "\n") { mode = "code"; out += c }
    } else if (mode === "block") {
      if (c === "*" && next === "/") { mode = "code"; i++ }
      else if (c === "\n") out += c
    } else if (mode === "string") {
      out += c
      if (c === "\\") out += src[++i] ?? ""
      else if (c === quote) mode = "code"
    } else {
      out += c
      if (c === "\\") out += src[++i] ?? ""
      else if (c === "`") mode = "code"
    }
  }
  return out
}

/** Local helpers whose body walks a directory; a call rooted at `src/` makes the file a src reader. */
function walkerNames(body: string): string[] {
  const names: string[] = []
  const defs = body.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)(?:\s*:\s*[^=]+?)?=>|function\s+(\w+)\s*\([^)]*\)(?:\s*:\s*[^{]+?)?\{/g)
  for (const def of defs) {
    const name = def[1] ?? def[2]
    if (name && /\breaddirSync\s*\(/.test(body.slice(def.index, def.index + 800))) names.push(name)
  }
  return names
}

/** Does this test file's text read a path under `src/` (imports and comments excluded)? */
export function fileReadsSrc(text: string): boolean {
  const body = stripComments(stripImports(text))
  const direct = body.split("\n").some((line) => READ_CALL.test(line) && (SRC_PATH.test(line) || SRC_SEGMENT.test(line)))
  if (direct) return true
  // Helper indirection: a local `read(path)` wrapper over readFileSync(join(root, path)), with
  // src/ literals fed through it (directly or via wrappers over it). The literal and the read
  // call sit on different lines, so only the helper definition plus a src/ literal proves it.
  const readHelper = /const\s+read\s*=\s*(?:async\s*)?\([^)]*\)(?:\s*:\s*[^=]+?)?=>\s*(?:await\s*)?readFileSync\(/.test(body)
  if (readHelper && (SRC_PATH.test(body) || SRC_SEGMENT.test(body))) return true
  // Whole-tree scans (size ratchet, env coverage): a local readdirSync walker called on `src/`,
  // or readdirSync rooted at `src/` directly.
  if (/readdirSync\s*\(\s*join\([^)]*["'`]src["'`]/.test(body)) return true
  for (const name of walkerNames(body)) {
    if (new RegExp(`\\b${name}\\s*\\([^)\\n]*(?:["'\`]src["'\`]|[\\w./-]*src\\/)`).test(body)) return true
  }
  // Candidate-dir resolution (citation validation): a dirs table containing `src/` whose entries
  // are joined under the root and probed/read.
  const candidateDirs = /const\s+\w*(?:DIRS|CANDIDATES)\w*\s*=\s*\[[\s\S]{0,600}?["'`]src["'`]/.test(body)
  return candidateDirs && /\b(?:existsSync|readFileSync)\s*\(/.test(body)
}

/** Sorted test-relative paths (from the given map) whose text reads `src/`. */
export function findSrcReads(files: Readonly<Record<string, string>>): string[] {
  return Object.keys(files).filter((path) => fileReadsSrc(files[path]!)).sort()
}

/** Human-readable lint failures: unlisted readers and stale allowlist entries. */
export function diagnose(files: Readonly<Record<string, string>>): string[] {
  const found = findSrcReads(files)
  const failures: string[] = []
  for (const path of found) {
    if (!(path in SRC_READ_ALLOWLIST)) {
      failures.push(`${path}: reads src/ as text but is not inventoried in script/gate/src-read-lint.ts; add an entry with a reason and owning backlog id, or replace the read with a behavioral test`)
    }
  }
  for (const path of Object.keys(SRC_READ_ALLOWLIST)) {
    if (!found.includes(path)) {
      failures.push(`${path}: allowlist entry is stale (file no longer reads src/); delete it from script/gate/src-read-lint.ts`)
    }
  }
  return failures
}

export function formatFailures(failures: readonly string[]): string {
  return ["src-read lint: test/src inventory drifted:", ...failures.map((f) => `  - ${f}`)].join("\n")
}

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

function collectTestFiles(dir: string, out: string[] = []): string[] {
  // An absent test/ tree collects no files, so diagnose() reports every allowlist
  // entry as stale instead of the scan dying on readdirSync before it can diagnose.
  // A presence-unknown directory (looped, unreadable) still fails loudly.
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (provesAbsence(error)) return out
    throw error
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectTestFiles(full, out)
    else if (/\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

function main(): void {
  const argv = process.argv.slice(2)
  const usage = "usage: bun script/gate/src-read-lint.ts"
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage)
    return
  }
  if (argv.length > 0) {
    console.error(usage)
    process.exit(2)
  }
  const files: Record<string, string> = {}
  for (const full of collectTestFiles(join(ROOT, "test"))) {
    files[relative(ROOT, full).split("\\").join("/")] = readFileSync(full, "utf8")
  }
  const failures = diagnose(files)
  if (failures.length > 0) {
    console.error(formatFailures(failures))
    process.exit(1)
  }
  console.log(`src-read lint: ok (${findSrcReads(files).length} inventoried test file(s) read src/ as text)`)
}

if (import.meta.main) main()

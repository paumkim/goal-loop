#!/usr/bin/env bun
/**
 * release.ts — one command for a release.
 *
 *   bun run release patch|minor|major|x.y.z [--agent <name>] [--dry-run]
 *     Prepare a release: bump package.json, rewrite every pin (`release:prepare`), add the
 *     release-<slug> SPEC/changelog pending notes, commit `chore(release): prepare v<version>`,
 *     run `bun run check`, and land the lease on dev through the coordinator flow.
 *
 *   bun run release publish [--yes] [--dry-run]
 *     Promote the released dev tree: merge dev into main, tag v<version>, push main and the
 *     tag to origin, and create the GitHub release. Prompts unless --yes; refuses non-TTY
 *     without --yes. --dry-run prints the exact commands and runs nothing.
 *
 * Pure helpers are exported for unit tests; I/O lives in main(), which runs only when executed
 * directly.
 */
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

const ROOT = join(import.meta.dir, "..", "..")
const COORDINATOR = join(ROOT, "packages", "coordinator", "bin", "coordinator")
const VERSION = /^\d+\.\d+\.\d+$/
const BUMPS = ["patch", "minor", "major"] as const

export interface PrepareOptions {
  readonly root: string
  readonly version: string
  readonly previous: string
  readonly slug: string
  readonly agent: string
}

export function parseVersion(text: string): string {
  const trimmed = text.trim().replace(/^v/, "")
  if (!VERSION.test(trimmed)) throw new Error(`not a version: ${text}`)
  return trimmed
}

/** Next version from patch/minor/major or an exact greater x.y.z. */
export function nextVersion(current: string, target: string): string {
  const base = parseVersion(current)
  if ((BUMPS as readonly string[]).includes(target)) {
    const [major, minor, patch] = base.split(".").map(Number) as [number, number, number]
    if (target === "major") return `${major + 1}.0.0`
    if (target === "minor") return `${major}.${minor + 1}.0`
    return `${major}.${minor}.${patch + 1}`
  }
  const exact = parseVersion(target)
  if (compare(exact, base) <= 0) throw new Error(`version ${exact} must be greater than ${base}`)
  return exact
}

function compare(a: string, b: string): number {
  const left = a.split(".").map(Number)
  const right = b.split(".").map(Number)
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** Lease slug for a release version: 2.1.1 -> release-2-1-1. */
export function releaseSlug(version: string): string {
  return `release-${parseVersion(version).replace(/\./g, "-")}`
}

/** Files a release lease may touch, for the coordinator claim. */
export function claimPaths(slug: string): string {
  return [
    "package.json",
    "README.md",
    "docs/install.html",
    "bin/goal-loop.mjs",
    `.goal-loop/spec-pending/${slug}.md`,
    `.goal-loop/changelog-pending/${slug}.md`,
  ].join(",")
}

/** Per-slug pending notes the invariant gate requires beside the bin/ pin change. */
export function pendingNotes(version: string, previous: string, slug: string): Record<string, string> {
  const summary = `promotes the dev changes since v${previous}`
  return {
    [`.goal-loop/changelog-pending/${slug}.md`]:
      `<!-- behavior-change: ${slug} — Release ${version} ${summary}. It also updates package.json, README, install docs, and the CLI fallback to v${version}. -->\n`,
    [`.goal-loop/spec-pending/${slug}.md`]:
      `Release ${version} updates the package version, CLI fallback version, and GitHub install pins together. The install specifier is \`github:paumkim/goal-loop#v${version}\`. The release ${summary}.\n`,
  }
}

/** Replace the top-level version field in package.json text, keeping its formatting. */
export function withVersion(pkgText: string, version: string): string {
  const parsed: unknown = JSON.parse(pkgText)
  if (typeof parsed !== "object" || parsed === null || !("version" in parsed) ||
    typeof parsed.version !== "string" || !VERSION.test(parsed.version)) {
    throw new Error("package.json has no version field")
  }
  const range = topLevelVersionRange(pkgText)
  if (!range) throw new Error("package.json has no version field")
  const [start, end] = range
  return pkgText.slice(0, start) + JSON.stringify(version) + pkgText.slice(end)
}

function topLevelVersionRange(text: string): readonly [number, number] | null {
  let depth = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '"') {
      if (text[index] === "{" || text[index] === "[") depth += 1
      else if (text[index] === "}" || text[index] === "]") depth -= 1
      continue
    }
    const keyStart = index
    let escaped = false
    let keyEnd = index + 1
    for (; keyEnd < text.length; keyEnd += 1) {
      const char = text[keyEnd]!
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') break
    }
    if (depth === 1 && JSON.parse(text.slice(keyStart, keyEnd + 1)) === "version") {
      const versionValue = /^\s*:\s*("(?:\\.|[^"\\])*")/.exec(text.slice(keyEnd + 1))
      if (versionValue) {
        const start = keyEnd + 1 + versionValue[0]!.length - versionValue[1]!.length
        return [start, start + versionValue[1]!.length]
      }
    }
    index = keyEnd
  }
  return null
}

interface RunResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

function run(cwd: string, argv: readonly string[], dryRun = false, inherit = false): RunResult {
  if (dryRun) {
    process.stdout.write(`  [dry-run] ${argv.join(" ")}  (in ${cwd})\n`)
    return { status: 0, stdout: "", stderr: "" }
  }
  const done = spawnSync(argv[0]!, argv.slice(1), {
    cwd,
    encoding: "utf8",
    stdio: inherit ? "inherit" : "pipe",
  })
  const result = { status: done.status ?? 1, stdout: done.stdout ?? "", stderr: done.stderr ?? "" }
  if (inherit) return { status: result.status, stdout: "", stderr: "" }
  return result
}

function must(cwd: string, argv: readonly string[], dryRun = false, inherit = false): RunResult {
  const result = run(cwd, argv, dryRun, inherit)
  if (result.status !== 0) {
    if (result.stderr) process.stderr.write(result.stderr)
    throw new Error(`command failed (${result.status}): ${argv.join(" ")}`)
  }
  return result
}

function git(cwd: string, args: readonly string[]): string {
  return must(cwd, ["git", ...args]).stdout.trim()
}

function mainWorktree(cwd: string): string {
  const first = git(cwd, ["worktree", "list", "--porcelain"]).split("\n").find((line) => line.startsWith("worktree "))
  return first ? first.slice("worktree ".length) : cwd
}

function usage(): void {
  console.log(`usage:
  bun run release <patch|minor|major|x.y.z> [--agent <name>] [--dry-run]
  bun run release publish [--yes] [--dry-run]
  bun run release --help`)
}

interface Parsed {
  readonly command: string
  readonly target: string
  readonly agent: string
  readonly yes: boolean
  readonly dryRun: boolean
}

function parseArgs(argv: readonly string[]): Parsed | null {
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) return null
  let agent = "release"
  let yes = false
  let dryRun = false
  const positional: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "--agent") {
      const value = argv[index + 1]
      if (!value || value.startsWith("-")) throw new Error("--agent requires a value")
      agent = value
      index += 1
    } else if (arg === "--yes") yes = true
    else if (arg === "--dry-run") dryRun = true
    else if (arg.startsWith("-")) throw new Error(`unknown flag ${arg}`)
    else positional.push(arg)
  }
  if (positional.length === 0 || positional.length > 2) throw new Error("expected <patch|minor|major|x.y.z> or publish")
  return { command: positional[0]!, target: positional[1] ?? "", agent, yes, dryRun }
}

function prepare(options: PrepareOptions, dryRun: boolean): void {
  const { root, version, previous, slug, agent } = options
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
  if (branch !== "dev") throw new Error(`run from the dev checkout (now on ${branch})`)
  if (mainWorktree(root) !== root) throw new Error(`run from the main checkout, not a linked worktree (${root})`)
  if (git(root, ["status", "--porcelain", "--untracked-files=no"]) !== "") throw new Error("working tree is not clean")
  const tag = `v${version}`
  if (run(root, ["git", "rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]).status === 0) {
    throw new Error(`tag ${tag} already exists`)
  }
  must(root, [COORDINATOR, "claim", slug, "--agent", agent, "--paths", claimPaths(slug)], dryRun)
  const worktree = join(root, "worktree", `wt-${slug}`)
  if (!dryRun && !existsSync(worktree)) throw new Error(`coordinator claim did not create ${worktree}`)

  const pkgPath = join(worktree, "package.json")
  if (dryRun) {
    console.log(`  [dry-run] bump package.json ${previous} -> ${version}`)
    console.log(`  [dry-run] bun script/gate/version-pins.ts --write`)
    for (const path of Object.keys(pendingNotes(version, previous, slug))) console.log(`  [dry-run] write ${path}`)
    must(worktree, ["git", "add", "package.json", "README.md", "docs/install.html", "bin/goal-loop.mjs",
      `.goal-loop/spec-pending/${slug}.md`, `.goal-loop/changelog-pending/${slug}.md`], true)
    must(worktree, ["git", "commit", "-m", `chore(release): prepare ${tag}`], true)
    must(worktree, ["bun", "run", "check"], true, true)
    must(worktree, [COORDINATOR, "land", "--wait"], true, true)
    return
  }

  writeFileSync(pkgPath, withVersion(readFileSync(pkgPath, "utf8"), version))
  must(worktree, ["bun", "script/gate/version-pins.ts", "--write"], false, true)
  for (const [path, text] of Object.entries(pendingNotes(version, previous, slug))) {
    writeFileSync(join(worktree, path), text)
  }
  const touched = ["package.json", "README.md", "docs/install.html", "bin/goal-loop.mjs",
    `.goal-loop/spec-pending/${slug}.md`, `.goal-loop/changelog-pending/${slug}.md`]
  must(worktree, ["git", "add", ...touched])
  must(worktree, ["git", "commit", "-m", `chore(release): prepare ${tag}`])
  must(worktree, ["bun", "run", "check"], false, true)
  must(worktree, [COORDINATOR, "land", "--wait"], false, true)
  console.log(`released ${tag} on dev. Next: bun run release publish`)
}

async function confirm(question: string): Promise<string> {
  const reader = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise<string>((resolve) => reader.question(question, resolve))
  reader.close()
  return answer.trim().toLowerCase()
}

async function publish(root: string, dryRun: boolean, yes: boolean): Promise<void> {
  const version = parseVersion(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string)
  const tag = `v${version}`
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
  if (branch !== "dev") throw new Error(`run from the dev checkout (now on ${branch})`)
  if (mainWorktree(root) !== root) throw new Error(`run from the main checkout, not a linked worktree (${root})`)
  if (git(root, ["status", "--porcelain", "--untracked-files=no"]) !== "") throw new Error("working tree is not clean")
  if (run(root, ["git", "rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]).status === 0) {
    throw new Error(`tag ${tag} already exists`)
  }
  const steps: ReadonlyArray<readonly string[]> = [
    ["git", "fetch", "origin"],
    ["git", "checkout", "main"],
    ["git", "merge", "--no-ff", "dev", "-m", `merge dev into main for ${tag}`],
    ["git", "tag", "-a", tag, "-m", `goal-loop ${tag} — promote dev changes`],
    ["git", "push", "origin", "main"],
    ["git", "push", "origin", tag],
    ["gh", "release", "create", tag, "--title", tag, "--generate-notes"],
    ["git", "checkout", "dev"],
  ]
  console.log(`publish ${tag}:`)
  for (const step of steps) console.log(`  ${step.join(" ")}`)
  if (dryRun) return
  if (!yes) {
    if (!process.stdin.isTTY) throw new Error("publish pushes to origin; pass --yes to confirm in a non-terminal")
    const answer = await confirm(`Push main and ${tag} to origin and create the GitHub release? [y/N] `)
    if (answer !== "y" && answer !== "yes") throw new Error("aborted")
  }
  try {
    for (const step of steps) must(root, step, false, true)
  } finally {
    const now = run(root, ["git", "rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim()
    if (now === "main") run(root, ["git", "checkout", "dev"])
  }
  console.log(`published ${tag}: main and tag pushed to origin, GitHub release created`)
}

async function main(argv: readonly string[]): Promise<number> {
  let parsed: Parsed | null
  try {
    parsed = parseArgs(argv)
  } catch (error) {
    process.stderr.write(`release: ${(error as Error).message}\n`)
    usage()
    return 2
  }
  if (parsed === null) {
    usage()
    return 0
  }
  try {
    const root = git(ROOT, ["rev-parse", "--show-toplevel"])
    if (parsed.command === "publish") {
      if (parsed.target) throw new Error("publish takes no version argument")
      await publish(root, parsed.dryRun, parsed.yes)
      return 0
    }
    const previous = parseVersion(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string)
    const version = nextVersion(previous, parsed.command)
    const slug = releaseSlug(version)
    prepare({ root, version, previous, slug, agent: parsed.agent }, parsed.dryRun)
    return 0
  } catch (error) {
    process.stderr.write(`release: ${(error as Error).message}\n`)
    return 1
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))

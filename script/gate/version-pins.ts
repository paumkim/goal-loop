#!/usr/bin/env bun
/**
 * version-pins: one source of truth for the release version.
 *
 * `package.json` is authoritative. README.md and docs/install.html pin the install specifier to a
 * release tag, and bin/goal-loop.mjs carries a fallback version. Until now a release required an agent
 * to remember to bump all four by hand. This gate fails when any pin drifts; `bun run release:prepare`
 * rewrites every pin from package.json so the manual step no longer exists.
 *
 * Pure helpers are exported for unit tests; I/O lives in main(), which runs only when executed directly.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

/** Only ENOENT/ENOTDIR prove absence; ELOOP/EACCES leave presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}
/** EISDIR proves a directory sits where a file belongs; presence is known, the type is wrong. */
const isDirectoryPath = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "EISDIR"
const SPECIFIER = /github:paumkim\/goal-loop#v(\d+\.\d+\.\d+)/g
const FALLBACK = /(FALLBACK_VERSION\s*=\s*")(\d+\.\d+\.\d+)(")/

export const PIN_PATHS = ["README.md", "docs/install.html", "bin/goal-loop.mjs"] as const

export function expectedSpecifier(version: string): string {
  return `github:paumkim/goal-loop#v${version}`
}

/** Human-readable drift lines; empty means every pin matches the package version. */
export function pinDrift(version: string, files: Readonly<Record<string, string>>): string[] {
  const failures: string[] = []
  for (const path of PIN_PATHS) {
    const text = files[path]
    if (text === undefined) {
      failures.push(`${path}: missing file`)
      continue
    }
    if (path === "bin/goal-loop.mjs") {
      const match = FALLBACK.exec(text)
      if (!match) failures.push(`${path}: FALLBACK_VERSION declaration not found`)
      else if (match[2] !== version) failures.push(`${path}: FALLBACK_VERSION=${match[2]} expected ${version}`)
      continue
    }
    const seen = new Set([...text.matchAll(SPECIFIER)].map((m) => m[1]))
    if (seen.size === 0) failures.push(`${path}: release specifier not found (expected v${version})`)
    else {
      const wrong = [...seen].filter((pin) => pin !== version)
      if (wrong.length > 0) failures.push(`${path}: pins v${wrong.join(", v")} expected v${version}`)
    }
  }
  return failures
}

/** Rewrite every pin to the package version; returns only the files whose bytes changed. */
export function rewritePins(version: string, files: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const path of PIN_PATHS) {
    const text = files[path]
    if (text === undefined) continue
    const next =
      path === "bin/goal-loop.mjs"
        ? text.replace(FALLBACK, (_all, head: string, _old: string, tail: string) => `${head}${version}${tail}`)
        : text.replace(SPECIFIER, expectedSpecifier(version))
    if (next !== text) out[path] = next
  }
  return out
}

export function formatFailures(failures: readonly string[]): string {
  return ["version-pins: release pins drifted from package.json:", ...failures.map((f) => `  - ${f}`)].join("\n")
}

function main(): void {
  const args = process.argv.slice(2)
  if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
    console.log("usage: bun script/gate/version-pins.ts [--write]")
    return
  }
  const write = args.length === 1 && args[0] === "--write"
  if (args.length > 0 && !write) {
    console.error("usage: bun script/gate/version-pins.ts [--write]")
    process.exit(2)
  }
  let packageText: string
  try {
    packageText = readFileSync(join(ROOT, "package.json"), "utf8")
  } catch (error) {
    // A missing package.json is the FAIL line below, not a raw ENOENT stack; a looped
    // one still throws, failing loudly instead of reading as missing.
    if (isDirectoryPath(error)) {
      console.error("version-pins: package.json is not a file; restore package.json and rerun")
      process.exit(1)
    }
    if (!provesAbsence(error)) throw error
    console.error("version-pins: package.json is missing; restore package.json and rerun")
    process.exit(1)
  }
  const parsed: unknown = JSON.parse(packageText)
  const version =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as { version?: unknown }).version : undefined
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    console.error("version-pins: package.json has no valid semantic version")
    process.exit(1)
  }
  const files: Record<string, string> = {}
  for (const path of PIN_PATHS) {
    try {
      files[path] = readFileSync(join(ROOT, path), "utf8")
    } catch (error) {
      // Absence leaves the path absent: reported as a missing file below (in both modes)
      // instead of a raw ENOENT stack — a rewrite cannot invent a missing file. Any other
      // failure (looped symlink, permission) still throws, failing loudly.
      // A directory at a pin path likewise reads as missing (the FAIL line names it)
      // instead of dying with a raw EISDIR stack.
      if (!provesAbsence(error) && !isDirectoryPath(error)) throw error
    }
  }
  const missing = PIN_PATHS.filter((path) => files[path] === undefined)
  if (missing.length > 0) {
    console.error(formatFailures(missing.map((path) => `${path}: missing file`)))
    console.error(`fix: restore the missing file(s), then bun run release:prepare  (rewrites every pin from package.json v${version})`)
    process.exit(1)
  }
  if (write) {
    const changed = rewritePins(version, files)
    for (const [path, text] of Object.entries(changed)) writeFileSync(join(ROOT, path), text)
    console.log(`version-pins: rewrote ${Object.keys(changed).length} file(s) to v${version}`)
    return
  }
  const failures = pinDrift(version, files)
  if (failures.length > 0) {
    console.error(formatFailures(failures))
    console.error(`fix: bun run release:prepare  (rewrites every pin from package.json v${version})`)
    process.exit(1)
  }
  console.log(`version-pins: ok (all release pins match package.json v${version})`)
}

if (import.meta.main) main()

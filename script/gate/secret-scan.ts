#!/usr/bin/env bun
/**
 * secret-scan: fail the gate when a credential shape appears in the tracked tree.
 *
 * The repo is public, so a real token in any tracked file is a leak the moment it is committed
 * and history keeps it forever. This gate scans every tracked file (binary ones skipped) for
 * high-confidence credential shapes: PEM private key blocks, provider token prefixes, JWTs and
 * credentials embedded in URLs. A finding prints path, line, kind and a MASKED prefix only -
 * the full value never reaches the log.
 *
 * Deliberately fake values are allowed by exact value: the local-context redaction fixtures
 * contain token-shaped placeholders, and each one is listed once in ALLOWLIST. Adding a new
 * fake value is a deliberate diff, which is exactly the review moment a real secret would need.
 *
 * The tracked tree only (via `git ls-files`): the result is identical in a worktree, a merge
 * scratch tree and CI, and an ignored local env file never fails the gate. History is not
 * rewritten or scanned - a secret found in an old commit must be rotated, not "fixed" here.
 *
 * Pure helpers are exported for unit tests; I/O lives in main(), which runs only when the file
 * is executed directly.
 */
import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync, readlinkSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

export interface SecretPattern {
  readonly kind: string
  readonly pattern: RegExp
}

/** High-confidence credential shapes. Each pattern is global so `matchAll` enumerates every hit. */
export const PATTERNS: readonly SecretPattern[] = [
  // A complete PEM block with a real body; a one-line fixture stub stays under the 60-char floor.
  { kind: "private-key", pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]{60,}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g },
  { kind: "aws-access-key-id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "github-token", pattern: /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{22,}\b/g },
  { kind: "gitlab-token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  // A body whose class includes `-` takes no trailing `\b` (no boundary after a non-word char at
  // the end of a token) and an unbounded tail, so a key ending in `-` is still reported whole.
  { kind: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35,}/g },
  { kind: "google-oauth-token", pattern: /\bya29\.[A-Za-z0-9_-]{16,}/g },
  { kind: "slack-token", pattern: /\bxox[a-z]-[A-Za-z0-9-]{10,}/g },
  { kind: "slack-app-token", pattern: /\bxapp-[A-Za-z0-9-]{8,}/g },
  { kind: "stripe-key", pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { kind: "openai-style-key", pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/g },
  { kind: "npm-token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: "age-secret-key", pattern: /\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g },
  { kind: "huggingface-token", pattern: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { kind: "sendgrid-key", pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43,}/g },
  { kind: "vault-token", pattern: /\bhvs\.[A-Za-z0-9_-]{24,}/g },
  { kind: "digitalocean-token", pattern: /\bdop_v1_[a-f0-9]{64}\b/g },
  { kind: "shopify-token", pattern: /\b(?:shpat|shpss|shpca|shppa)_[A-Za-z0-9]{16,}/g },
  { kind: "docker-token", pattern: /\bdckr_pat_[A-Za-z0-9_-]{16,}/g },
  { kind: "pypi-token", pattern: /\bpypi-[A-Za-z0-9_-]{16,}/g },
  { kind: "linear-token", pattern: /\blin_api_[A-Za-z0-9]{16,}/g },
  { kind: "atlassian-token", pattern: /\bATATT[A-Za-z0-9_=-]{16,}/g },
  { kind: "twilio-api-key", pattern: /\bSK[0-9a-fA-F]{32}\b/g },
  // Three dotted base64url segments; the id segment starts with M or N and the lengths are fixed.
  { kind: "discord-bot-token", pattern: /\b[MN][A-Za-z\d]{23,25}\.[\w-]{6}\.[\w-]{27,}/g },
  { kind: "telegram-bot-token", pattern: /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{30,}/g },
  { kind: "slack-webhook", pattern: /\bhooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+/g },
  { kind: "stripe-webhook-secret", pattern: /\bwhsec_[A-Za-z0-9]{24,}/g },
  { kind: "azure-account-key", pattern: /\bAccountKey\s*=\s*[A-Za-z0-9+/=]{32,}/gi },
  { kind: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  // Any URL userinfo is credential-shaped: `user:pass@`, `:pass@` (redis-style), a bare `token@`
  // and a password containing `@` all end at the last `@` before the path. Mirrors the runtime
  // redaction, minus its scheme-less `//` form (an ordinary comment can look like one).
  { kind: "url-credentials", pattern: /[a-z][a-z0-9+.-]*:\/\/[^\s/?#]+@/gi },
]

/**
 * Exact fake values the tree may contain. These are redaction-test fixtures, never live
 * credentials. Keep the list exact (no wildcard prefixes) so an allowlisted placeholder cannot
 * hide a different value, and add an entry only after checking the value is genuinely fake.
 */
export const ALLOWLIST: readonly string[] = [
  // packages/local-context/test/redact.test.ts and no-secret-leakage.test.ts fixtures
  "AKIAIOSFODNN7EXAMPLE",
  "sk-abcdef0123456789abcdef",
  "ghp_abcdef0123456789abcdef",
  "ghp_abcdef0123456789abcdef0123",
  "github_pat_abcdef0123456789abcdef_0123",
  "xoxb-1234-5678-abcdef",
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFEMSsa_XYZ",
  "postgres://user:secret@",
  "https://user:hunter2@",
  // Localhost placeholder in llama.cpp-dory's chat tutorial fixture (ai-tutorial.ts)
  "postgresql://user:password@",
  // Negative-test URL in llama.cpp-dory's ui/apps/chat/tests/unit/mcp-hf-account.test.ts: no
  // credential, only the userinfo shape isHuggingFaceMcpUrl must reject; the pattern stops at `@`.
  "https://user@",
]

export interface Finding {
  readonly path: string
  readonly line: number
  readonly kind: string
  readonly value: string
}

/** Never print a full secret: four characters are enough to recognize it at the source. */
export function maskSecret(value: string): string {
  return `${value.slice(0, 4)}…(${value.length} chars)`
}

/** 1-based line number of a character offset. */
export function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

/** True when the buffer looks binary (a NUL byte in the first 8000 bytes); such files are skipped. */
export function isBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 8000)
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return true
  return false
}

/**
 * Tracked paths read from one checkout, as path-to-text. A tracked path is not always a regular
 * file: a symlink's blob is its target text (following it would scan bytes outside the tree, and
 * a dangling one throws), a gitlink (submodule) is a directory, and a file deleted from this
 * checkout still exists in the index. Read what git stores, skip what has no file content here,
 * and never crash the gate on an odd tree.
 */
export function readTrackedFiles(root: string, paths: readonly string[]): Record<string, string> {
  const files: Record<string, string> = {}
  for (const path of paths) {
    const full = join(root, path)
    let bytes: Uint8Array
    try {
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) bytes = Buffer.from(readlinkSync(full))
      else if (!stat.isFile()) continue
      else bytes = readFileSync(full)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      // Tracked but absent here (a deletion in this checkout): a fresh checkout still scans it.
      if (code === "ENOENT" || code === "ENOTDIR") continue
      throw error
    }
    if (isBinary(bytes)) continue
    files[path] = Buffer.from(bytes).toString("utf8")
  }
  return files
}

/**
 * Every credential-shaped match in one file's text, minus exact placeholders. Only an exact
 * match is allowed, never a prefix or a substring, so an allowlisted fake cannot hide a
 * different value beside it.
 */
export function scanText(path: string, text: string, allowlist: readonly string[] = ALLOWLIST): Finding[] {
  const findings: Finding[] = []
  for (const { kind, pattern } of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const value = match[0]
      if (allowlist.includes(value)) continue
      findings.push({ path, line: lineAt(text, match.index ?? 0), kind, value })
    }
  }
  // Equal lines tiebreak by code-unit order, not localeCompare: ICU collation is locale-dependent
  // (case, punctuation and accents rank differently per locale), so the same report could order
  // differently on different machines — mirroring the telemetry/session-report siblings.
  return findings.sort((a, b) => a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0))
}

/** Findings across a path-to-text map, in stable path order. */
export function scanFiles(files: Readonly<Record<string, string>>): Finding[] {
  return Object.keys(files)
    .sort()
    .flatMap((path) => scanText(path, files[path]!))
}

export function formatFindings(findings: readonly Finding[]): string {
  return [
    "secret-scan: potential secret(s) in tracked files (never commit a live credential):",
    ...findings.map((f) => `  - ${f.path}:${f.line}  ${f.kind}  ${maskSecret(f.value)}`),
    "fix: rotate the value, replace it with an env-var reference, and allowlist only verified fakes",
  ].join("\n")
}

function main(): void {
  const argv = process.argv.slice(2)
  const usage = "usage: bun script/gate/secret-scan.ts [--root <directory>]"
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage)
    return
  }
  let root = ROOT
  if (argv.length === 2 && argv[0] === "--root" && argv[1]) {
    root = argv[1]
  } else if (argv.length > 0) {
    console.error(usage)
    process.exit(2)
  }
  // Outside a git checkout git dies with a raw fatal + stack; report the failed
  // listing as one line instead. stdio is piped so the child's stderr cannot leak raw.
  let listed: string
  try {
    listed = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
  } catch {
    console.error("secret-scan: git ls-files failed; run inside a git checkout")
    process.exit(1)
  }
  const files = readTrackedFiles(root, listed.split("\0").filter((path) => path.length > 0))
  const findings = scanFiles(files)
  if (findings.length > 0) {
    console.error(formatFindings(findings))
    process.exit(1)
  }
  console.log(`secret-scan: ok (${Object.keys(files).length} tracked file(s) scanned, no credential shapes)`)
}

if (import.meta.main) main()

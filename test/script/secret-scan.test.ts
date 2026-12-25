/**
 * Pinning test for script/gate/secret-scan.ts: every credential shape the gate claims to catch
 * is detected, exact placeholders pass, and a finding never prints the full value. Token-shaped
 * inputs are assembled at runtime so this test file stays clean under the gate it pins.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ALLOWLIST, formatFindings, isBinary, maskSecret, readTrackedFiles, scanFiles, scanText } from "../../script/gate/secret-scan.ts"
import { redactSecrets, TOKEN_PATTERNS } from "../../packages/local-context/src/redact.ts"

const ROOT = join(import.meta.dir, "..", "..")
const SCRIPT = join(ROOT, "script", "gate", "secret-scan.ts")

/** Join fragments: the assembled value never appears as one literal in this file. */
const fake = (...parts: string[]): string => parts.join("")
const run = (char: string, count: number): string => char.repeat(count)

const AWS_KEY = fake("AKIA", run("Q", 16))
const GITHUB_TOKEN = fake("ghp", "_", run("a", 36))
const GOOGLE_KEY = fake("AIza", run("B", 35))
const GOOGLE_OAUTH = fake("ya29.", run("s", 24))
const SLACK_TOKEN = fake("xoxb", "-1234567890-abcdef")
const STRIPE_KEY = fake("sk", "_live_", run("c", 24))
const OPENAI_KEY = fake("sk", "-proj-", run("d", 32))
const NPM_TOKEN = fake("npm", "_", run("e", 36))
const AGE_KEY = fake("AGE", "-SECRET-KEY-1", run("Q", 52))
const JWT = fake("eyJhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", run("f", 20))
const SENDGRID_KEY = fake("SG.", run("m", 22), ".", run("n", 43))
const VAULT_TOKEN = fake("hvs.", run("o", 24))
const DIGITALOCEAN_TOKEN = fake("dop_v1_", run("f", 64))
const DISCORD_TOKEN = fake("M", run("a", 24), ".", "ABCDEF", ".", run("b", 30))
const TELEGRAM_TOKEN = fake("123456789:", run("t", 35))
const SLACK_WEBHOOK = fake("hooks.slack.com/services/T01234567/B01234567/", run("u", 24))
const STRIPE_WEBHOOK_SECRET = fake("whsec_", run("v", 32))
const URL_WITH_PASSWORD = fake("https://user:", "hunter3", "@example.com")
const PEM_BLOCK = fake("-----BEGIN ", "PRIVATE KEY-----", "\n", run("MIIE", 20), "\n", "-----END ", "PRIVATE KEY-----")

describe("secret shapes", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["aws-access-key-id", AWS_KEY],
    ["github-token", GITHUB_TOKEN],
    ["google-api-key", GOOGLE_KEY],
    ["google-oauth-token", GOOGLE_OAUTH],
    ["slack-token", SLACK_TOKEN],
    ["stripe-key", STRIPE_KEY],
    ["openai-style-key", OPENAI_KEY],
    ["npm-token", NPM_TOKEN],
    ["age-secret-key", AGE_KEY],
    ["sendgrid-key", SENDGRID_KEY],
    ["vault-token", VAULT_TOKEN],
    ["digitalocean-token", DIGITALOCEAN_TOKEN],
    ["shopify-token", fake("shpat_", run("m", 24))],
    ["docker-token", fake("dckr_pat_", run("n", 24))],
    ["pypi-token", fake("pypi-", run("o", 24))],
    ["linear-token", fake("lin_api_", run("p", 24))],
    ["atlassian-token", fake("ATATT", run("q", 24))],
    ["twilio-api-key", fake("SK", run("0", 32))],
    ["discord-bot-token", DISCORD_TOKEN],
    ["telegram-bot-token", TELEGRAM_TOKEN],
    ["slack-webhook", SLACK_WEBHOOK],
    ["stripe-webhook-secret", STRIPE_WEBHOOK_SECRET],
    ["azure-account-key", fake("Account", "Key=", run("A", 40))],
    ["jwt", JWT],
    ["url-credentials", URL_WITH_PASSWORD],
    ["private-key", PEM_BLOCK],
  ]
  for (const [kind, value] of cases) {
    test(`detects ${kind}`, () => {
      expect(scanText("f.ts", value).map((finding) => finding.kind)).toEqual([kind])
    })
  }

  test("detects a token whose last character is a non-word character", () => {
    // A base64url body can end in `-`: a trailing `\b` has no boundary there before a space, so a
    // fixed-length token was missed whole and a variable-length one was reported without its tail.
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["google-api-key", fake("AIza", run("B", 34), "-")],
      ["slack-token", fake(SLACK_TOKEN, "-")],
      ["openai-style-key", fake(OPENAI_KEY, "-")],
      ["jwt", fake(JWT, "-")],
    ]
    for (const [kind, value] of cases) {
      const findings = scanText("f.ts", value)
      expect(findings.map((finding) => finding.kind)).toEqual([kind])
      expect(findings[0]?.value).toBe(value)
    }
  })

  test("ordinary code is not flagged", () => {
    const ordinary = [
      'const sha = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"',
      'const id = "dff47bac-2a37-4183-bb7e-532f656246df"',
      'const path = "/home/someone/Projects/goal-loop"',
      "const ratio = 1 / 3",
      'const pkg = "Module.name.extension"',
    ].join("\n")
    expect(scanText("f.ts", ordinary)).toEqual([])
  })
})

describe("runtime redaction and the commit gate stay in parity", () => {
  /**
   * One fixture per runtime-redacted credential shape, assembled at runtime so this file stays
   * clean under the gate it pins. `gateException` documents a shape the gate deliberately does
   * not flag; every other fixture must be both redacted and reported.
   */
  const SHAPE_FIXTURES: ReadonlyArray<{ name: string; token: string; gateException?: string }> = [
    { name: "anthropic key", token: fake("sk-ant-", run("a", 32)) },
    { name: "openai-style key", token: fake("sk-", run("b", 32)) },
    { name: "stripe key", token: fake("sk_live_", run("c", 24)) },
    { name: "github token", token: fake("ghp", "_", run("d", 36)) },
    { name: "github fine-grained token", token: fake("github_pat_", run("e", 22), "_", run("f", 4)) },
    { name: "gitlab token", token: fake("glpat-", run("g", 20)) },
    { name: "slack token", token: fake("xoxb", "-1234567890-abcdef") },
    { name: "slack session token", token: fake("xoxc", "-1234567890-abcdef") },
    { name: "slack app token", token: fake("xapp-", "1-A01234567-", run("h", 24)) },
    { name: "aws access key id", token: fake("AKIA", run("Q", 16)) },
    { name: "aws temporary key id", token: fake("ASIA", run("Q", 16)) },
    { name: "google api key", token: fake("AIza", run("B", 35)) },
    { name: "google oauth token", token: GOOGLE_OAUTH },
    { name: "npm token", token: fake("npm_", run("i", 36)) },
    { name: "age secret key", token: fake("AGE-SECRET-KEY-1", run("Q", 52)) },
    { name: "huggingface token", token: fake("hf_", run("j", 34)) },
    { name: "sendgrid key", token: SENDGRID_KEY },
    { name: "vault token", token: VAULT_TOKEN },
    { name: "digitalocean token", token: DIGITALOCEAN_TOKEN },
    { name: "shopify token", token: fake("shpat_", run("m", 24)) },
    { name: "docker token", token: fake("dckr_pat_", run("n", 24)) },
    { name: "pypi token", token: fake("pypi-", run("o", 24)) },
    { name: "linear token", token: fake("lin_api_", run("p", 24)) },
    { name: "atlassian token", token: fake("ATATT", run("q", 24)) },
    { name: "twilio api key", token: fake("SK", run("0", 32)) },
    { name: "discord bot token", token: DISCORD_TOKEN },
    { name: "telegram bot token", token: TELEGRAM_TOKEN },
    { name: "slack incoming webhook", token: SLACK_WEBHOOK },
    { name: "stripe webhook secret", token: STRIPE_WEBHOOK_SECRET },
    { name: "jwt", token: fake("eyJhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", run("k", 20)) },
    { name: "bearer header", token: fake("Bearer ", run("l", 12)), gateException: "an auth scheme, not a standalone credential: the payload's own shape is what the gate matches" },
    { name: "basic header", token: fake("Basic ", "dXNlcjpwYXNz"), gateException: "same as bearer: a bare base64 blob is not high-confidence" },
    { name: "url credentials", token: fake("postgres://user:", "hunter3", "@example.com") },
    { name: "url credentials without a password", token: fake("https://", "hunter7", "@example.com") },
    { name: "url credentials with an @ in the password", token: fake("postgres://user:", "p@ss", "@example.com") },
    {
      name: "protocol-relative url credentials",
      token: fake("//user:", "hunter5", "@host/path"),
      gateException: "no scheme to anchor on: an ordinary `//bob@host` comment is not high-confidence",
    },
  ]

  /** `g` is stateful across `.test` calls; the pin asks only whether a shape matches at all. */
  const matches = (pattern: RegExp, token: string): boolean =>
    new RegExp(pattern.source, pattern.flags.replace("g", "")).test(token)

  test("every runtime token shape has a fixture", () => {
    const uncovered = TOKEN_PATTERNS.filter(
      (pattern) => !SHAPE_FIXTURES.some(({ token }) => matches(pattern, token)),
    ).map((pattern) => pattern.source)
    expect(uncovered).toEqual([])
  })

  for (const { name, token, gateException } of SHAPE_FIXTURES) {
    test(`${name}: ${gateException ? "documented gate exception" : "redacted and flagged"}`, () => {
      expect(redactSecrets(token)).not.toContain(token)
      const findings = scanText("f.ts", token)
      if (gateException) expect(findings).toEqual([])
      else expect(findings.length).toBeGreaterThan(0)
    })
  }
})

describe("allowlist", () => {
  test("every allowlisted placeholder passes", () => {
    for (const value of ALLOWLIST) expect(scanText("f.ts", value)).toEqual([])
  })

  test("allows the llama.cpp-dory bare-userinfo fixture and still flags a credential", () => {
    // ui/apps/chat/tests/unit/mcp-hf-account.test.ts negative fixture; the pattern stops at `@`.
    expect(scanText("f.ts", fake("https://", "user@", "huggingface.co/mcp"))).toEqual([])
    const credential = fake("https://", "user:secret@", "huggingface.co/mcp")
    expect(scanText("f.ts", credential).map((finding) => finding.kind)).toEqual(["url-credentials"])
  })
  test("only an exact match is allowed: one extra character still fails", () => {
    const githubFake = ALLOWLIST.find((value) => value.startsWith("ghp_"))
    expect(githubFake).toBeDefined()
    expect(scanText("f.ts", `${githubFake}X`).map((finding) => finding.kind)).toEqual(["github-token"])
  })
})

describe("findings", () => {
  test("report the 1-based line of the match", () => {
    const text = ["first", "second", `const token = "${AWS_KEY}"`, "fourth"].join("\n")
    expect(scanText("f.ts", text)).toEqual([{ path: "f.ts", line: 3, kind: "aws-access-key-id", value: AWS_KEY }])
  })

  test("mask the value and never print it whole", () => {
    const masked = maskSecret(AWS_KEY)
    expect(masked.startsWith(AWS_KEY.slice(0, 4))).toBe(true)
    expect(masked).not.toContain(AWS_KEY.slice(4))
    expect(formatFindings(scanText("f.ts", AWS_KEY))).not.toContain(AWS_KEY)
  })

  test("same-line findings tiebreak by code-unit kind order, not pattern order", () => {
    // PATTERNS lists aws-access-key-id before age-secret-key, but code-unit order puts
    // "age-…" first ('g' < 'w'); the report order must follow the kind, deterministically.
    const findings = scanText("f.ts", `${AWS_KEY} ${AGE_KEY}`)
    expect(findings.map((finding) => finding.kind)).toEqual(["age-secret-key", "aws-access-key-id"])
    expect(findings.every((finding) => finding.line === 1)).toBe(true)
  })

  test("scanFiles walks paths in stable order", () => {
    const findings = scanFiles({ "b.ts": AWS_KEY, "a.ts": `x\n${GITHUB_TOKEN}` })
    expect(findings.map((finding) => `${finding.path}:${finding.line}:${finding.kind}`)).toEqual([
      "a.ts:2:github-token",
      "b.ts:1:aws-access-key-id",
    ])
  })
})

describe("binary detection", () => {
  test("a NUL byte marks a file binary; plain text does not", () => {
    expect(isBinary(Buffer.from([0x61, 0x00, 0x62]))).toBe(true)
    expect(isBinary(Buffer.from("plain text"))).toBe(false)
  })
})

describe("tracked tree reads", () => {
  test("symlinks are read as target text, never followed; gitlinks and absent paths are skipped", () => {
    const root = mkdtempSync(join(tmpdir(), "secret-scan-tree-"))
    try {
      writeFileSync(join(root, "real.ts"), `const token = "${AWS_KEY}"`)
      writeFileSync(join(root, "outside.ts"), `const token = "${GITHUB_TOKEN}"`)
      symlinkSync("outside.ts", join(root, "link.ts"))
      symlinkSync("gone.ts", join(root, "dangling.ts"))
      mkdirSync(join(root, "submodule"))
      const files = readTrackedFiles(root, ["real.ts", "link.ts", "dangling.ts", "submodule", "deleted.ts"])
      expect(Object.keys(files)).toEqual(["real.ts", "link.ts", "dangling.ts"])
      expect(files["link.ts"]).toBe("outside.ts")
      expect(scanFiles(files).map((finding) => finding.kind)).toEqual(["aws-access-key-id"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("binary files are skipped", () => {
    const root = mkdtempSync(join(tmpdir(), "secret-scan-tree-"))
    try {
      writeFileSync(join(root, "blob.bin"), Buffer.from([0x61, 0x00, 0x62]))
      expect(readTrackedFiles(root, ["blob.bin"])).toEqual({})
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("CLI", () => {
  test("--help prints the usage and exits 0", () => {
    const result = spawnSync("bun", [SCRIPT, "--help"], { cwd: ROOT, encoding: "utf8" })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: bun script/gate/secret-scan.ts")
  })

  test("an unknown argument is a usage error", () => {
    const result = spawnSync("bun", [SCRIPT, "--bogus"], { cwd: ROOT, encoding: "utf8" })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("usage:")
  })

  test("--root scans the explicit checkout instead of the working directory", () => {
    const root = mkdtempSync(join(tmpdir(), "secret-scan-root-"))
    try {
      expect(spawnSync("git", ["init", "--quiet"], { cwd: root }).status).toBe(0)
      writeFileSync(join(root, "leak.ts"), `const token = "${AWS_KEY}"`)
      expect(spawnSync("git", ["add", "leak.ts"], { cwd: root }).status).toBe(0)
      const result = spawnSync("bun", [SCRIPT, "--root", root], { cwd: ROOT, encoding: "utf8" })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("leak.ts:1  aws-access-key-id")
      expect(result.stderr).not.toContain(AWS_KEY)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the tracked tree is clean and the gate reports it", () => {
    const result = spawnSync("bun", [SCRIPT], { cwd: ROOT, encoding: "utf8" })
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/^secret-scan: ok \(\d+ tracked file\(s\) scanned/)
  })
})

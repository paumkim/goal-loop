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

const ROOT = join(import.meta.dir, "..", "..")
const SCRIPT = join(ROOT, "script", "gate", "secret-scan.ts")

/** Join fragments: the assembled value never appears as one literal in this file. */
const fake = (...parts: string[]): string => parts.join("")
const run = (char: string, count: number): string => char.repeat(count)

const AWS_KEY = fake("AKIA", run("Q", 16))
const GITHUB_TOKEN = fake("ghp", "_", run("a", 36))
const GOOGLE_KEY = fake("AIza", run("B", 35))
const SLACK_TOKEN = fake("xoxb", "-1234567890-abcdef")
const STRIPE_KEY = fake("sk", "_live_", run("c", 24))
const OPENAI_KEY = fake("sk", "-proj-", run("d", 32))
const NPM_TOKEN = fake("npm", "_", run("e", 36))
const AGE_KEY = fake("AGE", "-SECRET-KEY-1", run("Q", 52))
const JWT = fake("eyJhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", run("f", 20))
const URL_WITH_PASSWORD = fake("https://user:", "hunter3", "@example.com")
const PEM_BLOCK = fake("-----BEGIN ", "PRIVATE KEY-----", "\n", run("MIIE", 20), "\n", "-----END ", "PRIVATE KEY-----")

describe("secret shapes", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["aws-access-key-id", AWS_KEY],
    ["github-token", GITHUB_TOKEN],
    ["google-api-key", GOOGLE_KEY],
    ["slack-token", SLACK_TOKEN],
    ["stripe-key", STRIPE_KEY],
    ["openai-style-key", OPENAI_KEY],
    ["npm-token", NPM_TOKEN],
    ["age-secret-key", AGE_KEY],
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
    ].join("\n")
    expect(scanText("f.ts", ordinary)).toEqual([])
  })
})

describe("allowlist", () => {
  test("every allowlisted placeholder passes", () => {
    for (const value of ALLOWLIST) expect(scanText("f.ts", value)).toEqual([])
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

  test("the tracked tree is clean and the gate reports it", () => {
    const result = spawnSync("bun", [SCRIPT], { cwd: ROOT, encoding: "utf8" })
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/^secret-scan: ok \(\d+ tracked file\(s\) scanned/)
  })
})

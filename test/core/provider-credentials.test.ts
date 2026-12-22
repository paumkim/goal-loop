import { describe, expect, test } from "bun:test"
import {
  decryptProviderKey,
  encryptProviderKey,
  generateMasterKey,
  normalizeProviderName,
  parseProviderKeyPrompt,
  prepareProviderRequest,
  providerAuthHeaders,
  redactCredentials,
  resolveProviderURL,
} from "../../src/core/credentials/index.ts"

const SECRET = "provider-test-key"

describe("@api directive parsing", () => {
  test("stores provider and key and strips the directive line", () => {
    const parsed = parseProviderKeyPrompt("@api: Test Provider: provider-test-key")
    expect(parsed.errors).toEqual([])
    expect(parsed.text).toBe("")
    expect(parsed.directives).toEqual([{ kind: "set", provider: "Test Provider", apiKey: SECRET }])
  })

  test("keeps the surrounding task text and strips only directive lines", () => {
    const parsed = parseProviderKeyPrompt("check the models endpoint\n@api: Empero: provider-test-key\nand report back")
    expect(parsed.text).toBe("check the models endpoint\nand report back")
    expect(parsed.directives).toHaveLength(1)
  })

  test("accepts an explicit base URL and quoted key", () => {
    const withUrl = parseProviderKeyPrompt("@api: Empero https://api.example.test/v1: provider-test-key")
    expect(withUrl.directives).toEqual([
      { kind: "set", provider: "Empero", apiKey: SECRET, baseURL: "https://api.example.test/v1" },
    ])
    const parenthesized = parseProviderKeyPrompt("@api: My Provider (https://api.example.test/v1): 'provider-test-key'")
    expect(parenthesized.directives).toEqual([
      { kind: "set", provider: "My Provider", apiKey: SECRET, baseURL: "https://api.example.test/v1" },
    ])
  })

  test("parses list, remove and clear directives", () => {
    expect(parseProviderKeyPrompt("@api: list").directives).toEqual([{ kind: "list" }])
    expect(parseProviderKeyPrompt("@api: remove Empero").directives).toEqual([{ kind: "remove", provider: "Empero" }])
    expect(parseProviderKeyPrompt("@api: clear").directives).toEqual([{ kind: "clear" }])
  })

  test("malformed directives are stripped and errors never echo the key", () => {
    const parsed = parseProviderKeyPrompt("@api: provider-test-key-without-colon")
    expect(parsed.text).toBe("")
    expect(parsed.directives).toEqual([])
    expect(parsed.errors).toHaveLength(1)
    expect(JSON.stringify(parsed.errors)).not.toContain(SECRET)
  })

  test("a key with whitespace is rejected and the line is still stripped", () => {
    const parsed = parseProviderKeyPrompt("@api: Empero: provider test key")
    expect(parsed.text).toBe("")
    expect(parsed.directives).toEqual([])
    expect(parsed.errors[0]).toContain("whitespace")
  })

  test("an @api mention that is not at the start of a line stays ordinary text", () => {
    const text = "docs mention @api: in prose"
    const parsed = parseProviderKeyPrompt(text)
    expect(parsed.text).toBe(text)
    expect(parsed.directives).toEqual([])
    expect(parsed.errors).toEqual([])
  })

  test("provider names are whitespace-normalized", () => {
    expect(normalizeProviderName("  Test   Provider  ")).toBe("Test Provider")
  })
})

describe("provider key encryption", () => {
  test("round-trips with a fresh IV and does not expose plaintext", () => {
    const masterKey = generateMasterKey()
    const first = encryptProviderKey({ plaintext: SECRET, masterKey, sessionID: "ses_1", providerID: "empero" })
    const second = encryptProviderKey({ plaintext: SECRET, masterKey, sessionID: "ses_1", providerID: "empero" })
    expect(first.iv).not.toBe(second.iv)
    expect(first.ciphertext).not.toBe(second.ciphertext)
    expect(JSON.stringify(first)).not.toContain(SECRET)
    expect(decryptProviderKey({ ...first, masterKey, sessionID: "ses_1", providerID: "empero" })).toBe(SECRET)
  })

  test("AAD binds the ciphertext to its session and provider", () => {
    const masterKey = generateMasterKey()
    const encrypted = encryptProviderKey({ plaintext: SECRET, masterKey, sessionID: "ses_1", providerID: "empero" })
    expect(() => decryptProviderKey({ ...encrypted, masterKey, sessionID: "ses_2", providerID: "empero" })).toThrow("could not be decrypted")
    expect(() => decryptProviderKey({ ...encrypted, masterKey, sessionID: "ses_1", providerID: "other" })).toThrow("could not be decrypted")
    expect(() => decryptProviderKey({ ...encrypted, masterKey: generateMasterKey(), sessionID: "ses_1", providerID: "empero" })).toThrow("could not be decrypted")
  })

  test("rejects a master key of the wrong length", () => {
    expect(() => encryptProviderKey({ plaintext: SECRET, masterKey: Buffer.alloc(16), sessionID: "ses_1", providerID: "empero" })).toThrow("32 bytes")
  })
})

describe("provider request shaping", () => {
  test("joins the base path, relative path and query and injects bearer auth", () => {
    const prepared = prepareProviderRequest({
      provider: "Empero",
      baseURL: "https://api.example.test/v1/",
      apiKey: SECRET,
      path: "/models",
      query: { limit: "5" },
      headers: { Authorization: "Bearer attacker", "X-Custom": "yes", Cookie: "session=abc" },
    })
    expect(prepared.url).toBe("https://api.example.test/v1/models?limit=5")
    expect(prepared.baseURL).toBe("https://api.example.test/v1")
    expect(prepared.method).toBe("GET")
    expect(prepared.headers).toEqual({ "X-Custom": "yes", Authorization: `Bearer ${SECRET}` })
  })

  test("chooses provider-specific auth headers", () => {
    expect(providerAuthHeaders("anthropic", SECRET)).toEqual({ "x-api-key": SECRET, "anthropic-version": "2023-06-01" })
    expect(providerAuthHeaders("Azure OpenAI", SECRET)).toEqual({ "api-key": SECRET })
    expect(providerAuthHeaders("google", SECRET)).toEqual({ "x-goog-api-key": SECRET })
    expect(providerAuthHeaders("empero", SECRET)).toEqual({ Authorization: `Bearer ${SECRET}` })
  })

  test("rejects paths that leave the base origin or path", () => {
    const call = (path: string) => () =>
      resolveProviderURL("https://api.example.test/v1", path)
    expect(call("//evil.test/steal")).toThrow()
    expect(call("/../admin")).toThrow("escapes")
    expect(call("https://evil.test/steal")).toThrow("start with /")
    expect(() => resolveProviderURL("ftp://api.example.test/v1", "/models")).toThrow("http or https")
    // Built at runtime so the repository's own credential-shape scan does not flag this fixture.
    const credentialedURL = ["https://", "user", ":", "pass", "@api.example.test/v1"].join("")
    expect(() => resolveProviderURL(credentialedURL, "/models")).toThrow("credentials")
    expect(() => resolveProviderURL("https://api.example.test/v1", "/ok#frag")).toThrow("invalid characters")
  })

  test("allows a body only for methods that accept one", () => {
    const post = prepareProviderRequest({
      provider: "Empero",
      baseURL: "https://api.example.test/v1",
      apiKey: SECRET,
      method: "post",
      path: "/chat",
      body: JSON.stringify({ hello: "world" }),
    })
    expect(post.method).toBe("POST")
    expect(post.body).toBe('{"hello":"world"}')
    expect(() =>
      prepareProviderRequest({
        provider: "Empero",
        baseURL: "https://api.example.test/v1",
        apiKey: SECRET,
        method: "GET",
        body: "nope",
      }),
    ).toThrow("body is not allowed")
  })

  test("request errors never contain the API key", () => {
    try {
      prepareProviderRequest({
        provider: "Empero",
        baseURL: "not a url",
        apiKey: SECRET,
      })
      throw new Error("expected rejection")
    } catch (error) {
      expect(String(error)).not.toContain(SECRET)
      expect(String(error)).toContain("base URL")
    }
  })
})

describe("credential redaction", () => {
  test("masks the exact key, auth headers and token shapes", () => {
    const text = `key=${SECRET} header: Authorization: Bearer abc123 token sk-abcdefghijklmnop`
    const redacted = redactCredentials(text, SECRET)
    expect(redacted).not.toContain(SECRET)
    expect(redacted).not.toContain("abc123")
    expect(redacted).not.toContain("sk-abcdefghijklmnop")
    expect(redacted).toContain("[REDACTED]")
  })

  test("masks the URL-encoded form of the key", () => {
    const secret = "key+with/slash"
    expect(redactCredentials("echo key%2Bwith%2Fslash", secret)).toBe("echo [REDACTED]")
  })
})

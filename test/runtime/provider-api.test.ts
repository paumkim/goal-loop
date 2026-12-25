import { describe, expect, test } from "bun:test"
import { callProviderApi } from "../../src/runtime/provider-api.ts"

const SECRET = "provider-test-key"
const BASE = "https://api.example.test/v1"

interface CapturedCall {
  readonly url: string
  readonly init: RequestInit | undefined
}

const fakeFetch = (
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: CapturedCall[] } => {
  const calls: CapturedCall[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch
  return { fetch: fetchImpl, calls }
}

describe("provider API calls", () => {
  test("injects the stored key and returns the redacted response", async () => {
    const { fetch, calls } = fakeFetch(() =>
      new Response(JSON.stringify({ ok: true, items: ["a"] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    const result = await callProviderApi(
      {
        provider: "Empero",
        baseURL: BASE,
        apiKey: SECRET,
        path: "/models",
        query: { limit: "5" },
        headers: { Authorization: "Bearer attacker", "X-Trace": "t1" },
      },
      { fetch },
    )
    expect(result.ok).toBe(true)
    expect(result.status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("https://api.example.test/v1/models?limit=5")
    expect(calls[0]!.init?.method).toBe("GET")
    const headers = calls[0]!.init?.headers as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${SECRET}`)
    expect(headers["X-Trace"]).toBe("t1")
    expect(headers.Cookie).toBeUndefined()
    expect(result.content).toContain("HTTP 200")
    expect(result.content).toContain("https://api.example.test/v1/models?limit=5")
    expect(result.content).toContain('"items":["a"]')
    expect(result.content).not.toContain(SECRET)
  })

  test("redacts the key echoed by the response body and headers", async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response(`{"echo":"${SECRET}","authorization":"Bearer ${SECRET}"}`, {
          status: 200,
          headers: { "content-type": "application/json", "x-echo": SECRET },
        }),
    )
    const result = await callProviderApi({ provider: "Empero", baseURL: BASE, apiKey: SECRET, path: "/echo" }, { fetch })
    expect(result.ok).toBe(true)
    expect(result.content).not.toContain(SECRET)
    expect(result.content).toContain("[REDACTED]")
  })

  test("bounds the response body and says it truncated", async () => {
    const longBody = "x".repeat(5000)
    const { fetch } = fakeFetch(() => new Response(longBody, { status: 200 }))
    const result = await callProviderApi(
      { provider: "Empero", baseURL: BASE, apiKey: SECRET, path: "/long" },
      { fetch, maxResponseChars: 200 },
    )
    expect(result.ok).toBe(true)
    expect(result.content).toContain("Body (truncated to 200 chars):")
    expect(result.content.length).toBeLessThan(1000)
  })

  test("returns non-2xx statuses as data, still redacted", async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response(JSON.stringify({ error: `invalid key ${SECRET}` }), {
          status: 401,
          statusText: "Unauthorized",
          headers: { "content-type": "application/json" },
        }),
    )
    const result = await callProviderApi({ provider: "Empero", baseURL: BASE, apiKey: SECRET, path: "/models" }, { fetch })
    expect(result.ok).toBe(false)
    expect(result.status).toBe(401)
    expect(result.content).toContain("HTTP 401 Unauthorized")
    expect(result.content).not.toContain(SECRET)
  })

  test("redacts network errors and never throws", async () => {
    const { fetch } = fakeFetch(() => {
      throw new Error(`connect failed with ${SECRET}`)
    })
    const result = await callProviderApi({ provider: "Empero", baseURL: BASE, apiKey: SECRET, path: "/models" }, { fetch })
    expect(result.ok).toBe(false)
    expect(result.content).toContain("API request failed")
    expect(result.content).not.toContain(SECRET)
  })

  test("does not follow redirects", async () => {
    const { fetch, calls } = fakeFetch(
      () => new Response("", { status: 302, headers: { location: "https://api.example.test/v1/next" } }),
    )
    const result = await callProviderApi({ provider: "Empero", baseURL: BASE, apiKey: SECRET, path: "/models" }, { fetch })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.init?.redirect).toBe("manual")
    expect(result.ok).toBe(false)
    expect(result.content).toContain("HTTP 302")
    expect(result.content).toContain("redirects are not followed")
  })

  test("rejects an escaping path before calling fetch", async () => {
    const { fetch, calls } = fakeFetch(() => new Response("should not run"))
    const result = await callProviderApi({ provider: "Empero", baseURL: BASE, apiKey: SECRET, path: "//evil.test/steal" }, { fetch })
    expect(calls).toHaveLength(0)
    expect(result.ok).toBe(false)
    expect(result.content).toContain("API request rejected")
    expect(result.content).not.toContain(SECRET)
  })

  test("times out bounded requests", async () => {
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })) as typeof fetch
    const result = await callProviderApi(
      { provider: "Empero", baseURL: BASE, apiKey: SECRET, path: "/slow" },
      { fetch: fetchImpl, timeoutMs: 20 },
    )
    expect(result.ok).toBe(false)
    expect(result.content).toContain("timed out after 100ms")
  })
})

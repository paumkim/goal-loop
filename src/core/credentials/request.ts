/**
 * Pure request shaping for the provider API tool: base-URL resolution, same-origin path
 * containment, header validation and in-process auth injection. The API key is added here and
 * never leaves this module except as an outbound request header.
 */
import { normalizeProviderName } from "./directive.ts"

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]

export interface ProviderApiRequestInput {
  readonly provider: string
  readonly baseURL: string
  readonly apiKey: string
  readonly method?: string
  readonly path?: string
  readonly query?: Readonly<Record<string, string>>
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

export interface PreparedProviderRequest {
  readonly provider: string
  readonly baseURL: string
  readonly url: string
  readonly method: HttpMethod
  readonly headers: Record<string, string>
  readonly body?: string
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
const HEADER_VALUE_INVALID = /[\r\n\u0000]/
const HEADER_MAX_CHARS = 8192
const MAX_QUERY_KEYS = 100

/**
 * Headers the caller may never set: auth is injected by goal-loop, and host/framing headers would
 * let a request spoof its destination or length. Ignored (overwritten by auth) rather than echoed.
 */
const RESERVED_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "cookie",
  "set-cookie",
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
])

export function parseProviderBaseURL(baseURL: string): URL {
  let base: URL
  try {
    base = new URL(baseURL)
  } catch {
    throw new Error("base URL is not a valid URL")
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") throw new Error("base URL must use http or https")
  if (base.username !== "" || base.password !== "") throw new Error("base URL must not contain credentials")
  if (base.search !== "" || base.hash !== "") throw new Error("base URL must not contain a query string or fragment")
  return base
}

/** The normalized base URL without a trailing slash. */
export function normalizeProviderBaseURL(baseURL: string): string {
  const base = parseProviderBaseURL(baseURL)
  const path = base.pathname.replace(/\/+$/, "")
  return `${base.origin}${path}`
}

/**
 * Resolve a relative API path under the base URL. Rejects absolute URLs, protocol-relative paths,
 * `..` escapes out of the base path, and anything that leaves the base origin.
 */
export function resolveProviderURL(baseURL: string, path = "", query?: Readonly<Record<string, string>>): string {
  const base = parseProviderBaseURL(baseURL)
  if (/[\r\n\\#]/.test(path)) throw new Error("API path contains invalid characters")
  if (path !== "" && !path.startsWith("/")) throw new Error("API path must start with /")
  if (path.startsWith("//")) throw new Error("API path must not start with //")
  const basePath = base.pathname.replace(/\/+$/, "")
  let url: URL
  try {
    url = new URL(`${base.origin}${basePath}${path || "/"}`)
  } catch {
    throw new Error("API path is not a valid URL path")
  }
  if (url.origin !== base.origin) throw new Error("API path must stay on the provider base URL origin")
  if (basePath !== "" && url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) {
    throw new Error("API path escapes the provider base URL path")
  }
  appendQuery(url, query)
  return url.toString()
}

function appendQuery(url: URL, query?: Readonly<Record<string, string>>): void {
  if (query === undefined) return
  const entries = Object.entries(query)
  if (entries.length > MAX_QUERY_KEYS) throw new Error(`query has more than ${MAX_QUERY_KEYS} parameters`)
  for (const [name, value] of entries) {
    if (typeof value !== "string") throw new Error("query values must be strings")
    url.searchParams.append(name, value)
  }
}

/** Default auth header per provider family; unknown providers get the common `Authorization: Bearer`. */
export function providerAuthHeaders(provider: string, apiKey: string): Record<string, string> {
  const id = provider.trim().toLowerCase()
  if (id.includes("anthropic") || id === "claude") return { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
  if (id.includes("azure")) return { "api-key": apiKey }
  if (id.includes("google") || id.includes("gemini")) return { "x-goog-api-key": apiKey }
  return { Authorization: `Bearer ${apiKey}` }
}

function normalizeHeaders(headers?: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [rawName, rawValue] of Object.entries(headers ?? {})) {
    const name = rawName.trim()
    if (!HEADER_NAME.test(name)) throw new Error(`header name "${name}" is invalid`)
    if (typeof rawValue !== "string") throw new Error(`header "${name}" must be a string`)
    if (HEADER_VALUE_INVALID.test(rawValue)) throw new Error(`header "${name}" contains invalid characters`)
    if (rawValue.length > HEADER_MAX_CHARS) throw new Error(`header "${name}" is too long`)
    if (RESERVED_HEADERS.has(name.toLowerCase())) continue
    out[name] = rawValue
  }
  return out
}

function normalizeMethod(method?: string): HttpMethod {
  const value = (method ?? "GET").trim().toUpperCase()
  if (!(HTTP_METHODS as readonly string[]).includes(value)) {
    throw new Error(`method must be one of ${HTTP_METHODS.join(", ")}`)
  }
  return value as HttpMethod
}

export function prepareProviderRequest(input: ProviderApiRequestInput): PreparedProviderRequest {
  const provider = normalizeProviderName(input.provider)
  if (provider === "") throw new Error("provider name is missing")
  if (typeof input.apiKey !== "string" || input.apiKey === "") throw new Error("API key is missing")
  const method = normalizeMethod(input.method)
  const body = input.body
  if (body !== undefined && typeof body !== "string") throw new Error("body must be a string")
  if (body !== undefined && (method === "GET" || method === "HEAD")) {
    throw new Error(`body is not allowed for ${method} requests`)
  }
  const baseURL = normalizeProviderBaseURL(input.baseURL)
  const url = resolveProviderURL(input.baseURL, input.path ?? "", input.query)
  const headers = normalizeHeaders(input.headers)
  const existing = new Set(Object.keys(headers).map((name) => name.toLowerCase()))
  for (const [name, value] of Object.entries(providerAuthHeaders(provider, input.apiKey))) {
    if (!existing.has(name.toLowerCase())) headers[name] = value
  }
  return { provider, baseURL, url, method, headers, ...(body !== undefined ? { body } : {}) }
}

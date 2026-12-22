/**
 * One outbound provider API call with the stored key injected in-process.
 *
 * Safety rails: same-origin and base-path containment live in the core request builder; redirects
 * are not followed; the timeout is bounded; only a bounded response body is read; and both the
 * exact key and credential-shaped values are redacted from everything returned to the model.
 */
import {
  prepareProviderRequest,
  redactCredentials,
  safeErrorMessage,
} from "../core/credentials/index.ts"
import type { PreparedProviderRequest, ProviderApiRequestInput } from "../core/credentials/index.ts"

export const DEFAULT_API_TIMEOUT_MS = 30_000
export const MAX_API_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_RESPONSE_CHARS = 60_000
const REDACTION_MARGIN_CHARS = 2048
const MAX_RESPONSE_HEADERS = 50
const MAX_RESPONSE_HEADER_CHARS = 2000

export interface ProviderApiDeps {
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
  readonly maxResponseChars?: number
}

export interface ProviderApiResult {
  readonly ok: boolean
  readonly status?: number
  readonly content: string
}

const clampTimeout = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_API_TIMEOUT_MS
  return Math.min(MAX_API_TIMEOUT_MS, Math.max(100, Math.floor(value)))
}

const clampMaxChars = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_RESPONSE_CHARS
  return Math.min(DEFAULT_MAX_RESPONSE_CHARS, Math.max(200, Math.floor(value)))
}

interface BoundedBody {
  readonly text: string
  readonly truncated: boolean
}

async function readBoundedBody(response: Response, limit: number): Promise<BoundedBody> {
  const reader = response.body?.getReader?.()
  if (!reader) {
    const text = await response.text()
    return { text: text.slice(0, limit), truncated: text.length > limit }
  }
  const decoder = new TextDecoder()
  let text = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    text += decoder.decode(value, { stream: true })
    if (text.length >= limit) {
      await reader.cancel().catch(() => {})
      return { text: text.slice(0, limit), truncated: true }
    }
  }
  text += decoder.decode()
  return { text: text.slice(0, limit), truncated: text.length > limit }
}

function formatResponseHeaders(headers: Headers, apiKey: string): string[] {
  const lines: string[] = []
  headers.forEach((value, name) => {
    if (lines.length >= MAX_RESPONSE_HEADERS) {
      if (lines[lines.length - 1] !== "[more response headers omitted]") lines.push("[more response headers omitted]")
      return
    }
    const raw = `${name}: ${value.length > MAX_RESPONSE_HEADER_CHARS ? `${value.slice(0, MAX_RESPONSE_HEADER_CHARS)}…` : value}`
    lines.push(redactCredentials(raw, apiKey))
  })
  return lines
}

function formatResult(input: {
  readonly input: ProviderApiRequestInput
  readonly prepared: PreparedProviderRequest
  readonly response: Response
  readonly body: BoundedBody
  readonly maxResponseChars: number
}): string {
  const { input: request, prepared, response, body, maxResponseChars } = input
  const statusLine = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`
  const headers = formatResponseHeaders(response.headers, request.apiKey)
  const safeBody = redactCredentials(body.text, request.apiKey)
  const truncated = body.truncated || safeBody.length > maxResponseChars
  const shownBody = safeBody.slice(0, maxResponseChars)
  const redirect =
    response.status >= 300 && response.status < 400
      ? "\nNote: redirects are not followed. Call the redirect Location path explicitly if it stays on the provider origin."
      : ""
  const headerText = headers.length > 0 ? `\n${headers.join("\n")}` : " (none)"
  return [
    statusLine,
    `Provider: ${prepared.provider}`,
    `Request: ${prepared.method} ${redactCredentials(prepared.url, request.apiKey)}`,
    `Response headers:${headerText}`,
    `Body${truncated ? ` (truncated to ${maxResponseChars} chars)` : ""}:`,
    shownBody === "" ? "(empty)" : shownBody,
  ].join("\n") + redirect
}

/** Execute one HTTP request against a provider base URL; never throws and never returns the API key. */
export async function callProviderApi(input: ProviderApiRequestInput, deps: ProviderApiDeps = {}): Promise<ProviderApiResult> {
  const timeoutMs = clampTimeout(deps.timeoutMs)
  const maxResponseChars = clampMaxChars(deps.maxResponseChars)
  let prepared: PreparedProviderRequest
  try {
    prepared = prepareProviderRequest(input)
  } catch (error) {
    return {
      ok: false,
      content: `API request rejected for provider "${input.provider}": ${safeErrorMessage(error, input.apiKey)}`,
    }
  }
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== "function") {
    return { ok: false, content: `API request failed for provider "${prepared.provider}": fetch is unavailable` }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(prepared.url, {
      method: prepared.method,
      headers: prepared.headers,
      redirect: "manual",
      signal: controller.signal,
      ...(prepared.body !== undefined ? { body: prepared.body } : {}),
    })
    const body = await readBoundedBody(response, maxResponseChars + REDACTION_MARGIN_CHARS)
    return {
      ok: response.ok,
      status: response.status,
      content: formatResult({ input, prepared, response, body, maxResponseChars }),
    }
  } catch (error) {
    const reason = controller.signal.aborted ? `timed out after ${timeoutMs}ms` : safeErrorMessage(error, input.apiKey)
    return { ok: false, content: `API request failed for provider "${prepared.provider}": ${reason}` }
  } finally {
    clearTimeout(timer)
  }
}

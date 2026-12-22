/**
 * The `goal_api_request` agent tool: call a provider API with a session-scoped stored key.
 *
 * The model names only the provider, method, relative path, query, headers and body. goal-loop
 * resolves the encrypted key, injects the auth header in-process, and returns the redacted HTTP
 * response. The key is never part of the tool input, output or error text.
 */
import type { Plugin } from "@opencode/plugin"
import {
  PROVIDER_API_TOOL_NAME,
  safeErrorMessage,
} from "../../core/credentials/index.ts"
import { isRecord } from "../../core/foundation/record.ts"
import { callProviderApi } from "../../runtime/provider-api.ts"
import type { ProviderKeyStore } from "../../runtime/provider-keys.ts"
import type { Logger } from "../../runtime/ports.ts"
import { formatStoredProviders } from "./api-directive.ts"

export interface ApiToolDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly providerKeys: ProviderKeyStore
  readonly resolveProviderBaseURL?: (provider: string) => string | undefined | Promise<string | undefined>
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
  readonly maxResponseChars?: number
}

type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string }

const ok = <T>(value: T): ParseResult<T> => ({ ok: true, value })
const bad = (error: string): ParseResult<never> => ({ ok: false, error })

interface ParsedRequest {
  readonly method?: string
  readonly path?: string
  readonly query?: Record<string, string>
  readonly headers?: Record<string, string>
  readonly body?: string
  readonly timeoutMs?: number
}

function readStringMap(value: unknown, field: string): ParseResult<Record<string, string> | undefined> {
  if (value === undefined) return ok(undefined)
  if (!isRecord(value)) return bad(`\`${field}\` must be an object`)
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry
    else if (typeof entry === "number" && Number.isFinite(entry)) out[key] = String(entry)
    else if (typeof entry === "boolean") out[key] = String(entry)
    else return bad(`\`${field}.${key}\` must be a string, number or boolean`)
  }
  return ok(out)
}

function readBody(raw: Record<string, unknown>): ParseResult<string | undefined> {
  const value = raw.body
  if (value === undefined) return ok(undefined)
  if (typeof value === "string") return ok(value)
  if (isRecord(value)) return ok(JSON.stringify(value))
  return bad("`body` must be a string or a JSON object")
}

function parseRequest(raw: Record<string, unknown>): ParseResult<ParsedRequest> {
  for (const field of ["method", "path"] as const) {
    if (raw[field] !== undefined && typeof raw[field] !== "string") return bad(`\`${field}\` must be a string when given`)
  }
  const timeout = raw.timeoutMs
  if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout))) {
    return bad("`timeoutMs` must be a finite number when given")
  }
  const query = readStringMap(raw.query, "query")
  if (!query.ok) return query
  const headers = readStringMap(raw.headers, "headers")
  if (!headers.ok) return headers
  const body = readBody(raw)
  if (!body.ok) return body
  return ok({
    ...(typeof raw.method === "string" ? { method: raw.method } : {}),
    ...(typeof raw.path === "string" ? { path: raw.path } : {}),
    ...(query.value !== undefined ? { query: query.value } : {}),
    ...(headers.value !== undefined ? { headers: headers.value } : {}),
    ...(body.value !== undefined ? { body: body.value } : {}),
    ...(typeof timeout === "number" ? { timeoutMs: timeout } : {}),
  })
}

export async function registerApiTool(deps: ApiToolDeps): Promise<void> {
  const { ctx, probe, providerKeys, resolveProviderBaseURL } = deps
  await ctx.tool.transform((editor) => {
    editor.add({
      name: PROVIDER_API_TOOL_NAME,
      description:
        "Call the HTTP API of a provider whose API key was stored for this session with an `@api:` prompt directive. " +
        "goal-loop injects the auth header in-process; the key is never shown to you. " +
        "Only paths under the provider's base URL origin and path are allowed, redirects are not followed, and response text is redacted. " +
        "Omit `provider` to list the providers registered for this session.",
      input: {
        type: "object",
        properties: {
          provider: { type: "string", description: "Provider name from an @api: directive; omit to list stored providers" },
          method: { type: "string", description: "HTTP method (GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS); default GET" },
          path: { type: "string", description: "Path relative to the provider base URL, starting with /; default /" },
          query: { type: "object", additionalProperties: { type: "string" }, description: "Query parameter values" },
          headers: { type: "object", additionalProperties: { type: "string" }, description: "Extra request headers; auth/credential headers are set by goal-loop and ignored here" },
          body: { type: "string", description: "Request body text, or a JSON object (sent as JSON)" },
          timeoutMs: { type: "number", description: "Optional timeout in milliseconds (max 120000)" },
        },
        required: [],
      } as const,
      async execute(input, toolContext) {
        if (probe) return { content: `${PROVIDER_API_TOOL_NAME} is unavailable in probe (read-only) mode.` }
        const raw = isRecord(input) ? input : {}
        if (raw.provider !== undefined && typeof raw.provider !== "string") {
          return { content: `${PROVIDER_API_TOOL_NAME} \`provider\` must be a string when given.` }
        }
        const provider = typeof raw.provider === "string" ? raw.provider.trim() : ""
        if (provider === "") return { content: await listProviders(toolContext.sessionID, providerKeys) }
        const parsed = parseRequest(raw)
        if (!parsed.ok) return { content: `${PROVIDER_API_TOOL_NAME}: ${parsed.error}.` }
        let stored: Awaited<ReturnType<ProviderKeyStore["get"]>>
        try {
          stored = await providerKeys.get(toolContext.sessionID, provider)
        } catch (error) {
          return { content: `Could not read the stored API credential for provider "${provider}": ${safeErrorMessage(error)}` }
        }
        if (!stored) return { content: await missingCredentialMessage(toolContext.sessionID, provider, providerKeys) }
        let baseURL = stored.baseURL
        if (baseURL === undefined) {
          try {
            baseURL = await resolveProviderBaseURL?.(stored.provider)
          } catch {
            baseURL = undefined
          }
        }
        if (baseURL === undefined || baseURL.trim() === "") {
          return {
            content: `No base URL is known for provider "${stored.provider}". Register it with \`@api: ${stored.provider} <https://...>: <key>\` or configure the provider in OpenCode.`,
          }
        }
        const request = parsed.value
        const result = await callProviderApi(
          {
            provider: stored.provider,
            baseURL,
            apiKey: stored.apiKey,
            ...(request.method !== undefined ? { method: request.method } : {}),
            ...(request.path !== undefined ? { path: request.path } : {}),
            ...(request.query !== undefined ? { query: request.query } : {}),
            ...(request.headers !== undefined ? { headers: request.headers } : {}),
            ...(request.body !== undefined ? { body: request.body } : {}),
          },
          {
            ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
            ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
            ...(deps.maxResponseChars !== undefined ? { maxResponseChars: deps.maxResponseChars } : {}),
          },
        )
        return { content: result.content }
      },
    })
  })
}

async function listProviders(sessionID: string, providerKeys: ProviderKeyStore): Promise<string> {
  try {
    return formatStoredProviders(await providerKeys.list(sessionID))
  } catch (error) {
    return `Could not list stored API providers: ${safeErrorMessage(error)}`
  }
}

async function missingCredentialMessage(sessionID: string, provider: string, providerKeys: ProviderKeyStore): Promise<string> {
  const listed = await listProviders(sessionID, providerKeys)
  return `No stored API credential for provider "${provider}" in this session. Register one with \`@api: ${provider}: <key>\` (or \`@api: ${provider} <https://...>: <key>\`). ${listed}`
}

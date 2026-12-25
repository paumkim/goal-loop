/**
 * `@api:` prompt directives.
 *
 * A line starting with `@api` is consumed before the host persists the prompt, so the key never
 * enters the transcript, the model request or a log line:
 *   @api: <provider>: <api key>
 *   @api: <provider> <http(s) base URL>: <api key>
 *   @api: list
 *   @api: remove <provider>
 *   @api: clear
 *
 * Parsing is pure and errors are deliberately generic: a malformed directive is still stripped
 * (the line may contain a real key) and the error never echoes the payload.
 */
import type { ParsedProviderKeyPrompt, ProviderKeyDirective } from "./types.ts"

export const API_DIRECTIVE_PREFIX = "@api"
export const API_KEYS_DIR_ENV = "GOAL_LOOP_API_KEYS_DIR"
export const PROVIDER_NAME_MAX_CHARS = 120

const DIRECTIVE_LINE = /^\s*@api(?:\s*:\s*|\s+|$)(.*)$/i
const BASE_URL_PATTERN = /https?:\/\/[^\s)\]'"]+/i
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const WHITESPACE = /\s/

type ParseOutcome = { readonly ok: true; readonly value: ProviderKeyDirective } | { readonly ok: false; readonly error: string }

const ok = (value: ProviderKeyDirective): ParseOutcome => ({ ok: true, value })
const fail = (error: string): ParseOutcome => ({ ok: false, error })

/** Collapse whitespace and trim: the display name for a provider, matched case-insensitively later. */
export function normalizeProviderName(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

function validateProviderName(value: string): string | undefined {
  const provider = normalizeProviderName(value)
  if (provider === "") return "provider name is missing"
  if (provider.length > PROVIDER_NAME_MAX_CHARS) return `provider name is longer than ${PROVIDER_NAME_MAX_CHARS} characters`
  if (CONTROL_CHARS.test(provider)) return "provider name contains control characters"
  return undefined
}

function validateApiKey(value: string): string | undefined {
  if (value === "") return "API key is missing"
  if (WHITESPACE.test(value)) return "API key must not contain whitespace"
  if (CONTROL_CHARS.test(value)) return "API key contains control characters"
  return undefined
}

function validateBaseURL(value: string): string | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return "base URL is not a valid URL"
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "base URL must use http or https"
  if (url.username !== "" || url.password !== "") return "base URL must not contain credentials"
  if (url.search !== "" || url.hash !== "") return "base URL must not contain a query string or fragment"
  return undefined
}

function unquote(value: string): string {
  if (value.length < 2) return value
  const first = value[0]
  const last = value[value.length - 1]
  if ((first === '"' || first === "'") && first === last) return value.slice(1, -1).trim()
  return value
}

function parseSet(payload: string): ParseOutcome {
  const urlMatch = BASE_URL_PATTERN.exec(payload)
  if (urlMatch) return parseSetWithURL(payload, urlMatch)
  const separator = payload.indexOf(":")
  if (separator === -1) return fail("expected `@api: <provider>: <api key>`")
  const provider = normalizeProviderName(payload.slice(0, separator))
  const apiKey = unquote(payload.slice(separator + 1).trim())
  const error = validateProviderName(provider) ?? validateApiKey(apiKey)
  if (error !== undefined) return fail(error)
  return ok({ kind: "set", provider, apiKey })
}

function parseSetWithURL(payload: string, match: RegExpExecArray): ParseOutcome {
  const rawURL = match[0]
  const baseURL = rawURL.replace(/[,;:]+$/, "")
  const before = payload.slice(0, match.index).replace(/[\s(\[]*[:=]?\s*$/, "")
  const after = payload.slice(match.index + rawURL.length).replace(/^[\s)\]]*[:=]?\s*/, "")
  const provider = normalizeProviderName(before)
  const apiKey = unquote(after.trim())
  const error = validateProviderName(provider) ?? validateApiKey(apiKey) ?? validateBaseURL(baseURL)
  if (error !== undefined) return fail(error)
  return ok({ kind: "set", provider, apiKey, baseURL })
}

function parseRemove(payload: string): ParseOutcome {
  const match = /^(?:remove|delete|forget)\s+(.+)$/i.exec(payload)
  if (!match) return parseSet(payload)
  const provider = normalizeProviderName(match[1] ?? "")
  const error = validateProviderName(provider)
  if (error !== undefined) return fail(error)
  return ok({ kind: "remove", provider })
}

function parseDirectivePayload(payload: string): ParseOutcome {
  if (payload === "") return fail("missing provider name and API key")
  if (/^list$/i.test(payload)) return ok({ kind: "list" })
  if (/^clear$/i.test(payload)) return ok({ kind: "clear" })
  return parseRemove(payload)
}

/**
 * Parse and strip every `@api` directive line. Directives are removed even when malformed so a
 * mistyped line carrying a real key can never reach the model or the transcript.
 */
export function parseProviderKeyPrompt(text: string): ParsedProviderKeyPrompt {
  const kept: string[] = []
  const directives: ProviderKeyDirective[] = []
  const errors: string[] = []
  for (const line of text.split("\n")) {
    const match = DIRECTIVE_LINE.exec(line)
    if (!match) {
      kept.push(line)
      continue
    }
    const outcome = parseDirectivePayload((match[1] ?? "").trim())
    if (outcome.ok) directives.push(outcome.value)
    else errors.push(outcome.error)
  }
  if (directives.length === 0 && errors.length === 0) return { text, directives, errors }
  const cleaned = kept.join("\n").replace(/^\n+/, "").replace(/\n+$/, "")
  return { text: cleaned, directives, errors }
}

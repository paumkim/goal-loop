/**
 * Redaction for provider API results. The exact registered key is removed literally (also when
 * URL-encoded), then credential-shaped values are masked. Over-redaction is safe; a leak is not.
 */
export const REDACTED_VALUE = "[REDACTED]"

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  /\b(?:sk|pk|rk)-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35,}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bBasic\s+[A-Za-z0-9+/=]+/gi,
]

const AUTH_HEADER_PATTERN =
  /((?:^|[\s"'])(?:authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key|set-cookie|cookie)\s*:\s*)[^\r\n"']*/gi

function replaceLiteral(text: string, needle: string): string {
  if (needle === "") return text
  return text.split(needle).join(REDACTED_VALUE)
}

/** Redact a text blob for safe display in a tool result or log. */
export function redactCredentials(text: string, secret?: string): string {
  let out = text
  if (secret) {
    out = replaceLiteral(out, secret)
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) out = replaceLiteral(out, encoded)
  }
  out = out.replace(AUTH_HEADER_PATTERN, (_match, prefix: string) => `${prefix}${REDACTED_VALUE}`)
  for (const pattern of CREDENTIAL_PATTERNS) {
    pattern.lastIndex = 0
    out = out.replace(pattern, REDACTED_VALUE)
  }
  return out
}

/** Build a short, key-safe error message from an arbitrary thrown value. */
export function safeErrorMessage(error: unknown, secret?: string): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error"
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? ""
  return redactCredentials(firstLine || "unknown error", secret).slice(0, 500)
}

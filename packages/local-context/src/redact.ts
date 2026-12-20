/**
 * Secret redaction. Nothing secret may reach the local database or any retrieval output.
 * Applied at ingest time to every string (command lines, paths, payload values, summaries)
 * and again defensively at output time. Private environment values are never read at all.
 */

export const REDACTED = "[REDACTED]"

/** Key names whose values are always secrets. Matched case-insensitively as substrings. */
const SENSITIVE_KEY_WORDS = [
  "password",
  "passwd",
  "passphrase",
  "secret",
  "token",
  "apikey",
  "api_key",
  "api-key",
  "access_key",
  "access-key",
  "secret_key",
  "secret-key",
  "private_key",
  "private-key",
  "privatekey",
  "credential",
  "authorization",
  "auth",
  "auth_token",
  "auth-token",
  "client_secret",
  "client-secret",
  "session_secret",
  "session-secret",
  "cookie",
  // Azure storage connection-string fields: `AccountKey=` / `SharedAccessKey=` carry the
  // account secret with no separator before `Key`, so the segment rules above miss them.
  "accountkey",
  "sharedaccesskey",
] as const

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** A separator inside a name is interchangeable: `api_key`, `api-key` and `api key` name the same thing. */
const NAME_SEPARATOR = "[ _-]"
/** Sensitive words as patterns. `auth` is left out: it is sensitive only as a whole segment, never a prefix. */
const SENSITIVE_WORD_SOURCES = SENSITIVE_KEY_WORDS.filter((word) => word !== "auth").map((word) => escapeRegExp(word).replace(/[_-]/g, NAME_SEPARATOR))

/** A key name containing any sensitive word; `api_key`, `GITHUB_TOKEN`, `db.password` all match. */
const SENSITIVE_KEY_SOURCE = `[A-Za-z0-9_.-]*(?:${SENSITIVE_WORD_SOURCES.join("|")})[A-Za-z0-9_.-]*`
/** Inside a quoted JSON key a space is part of the name, so the run around a word may hold one too. */
const QUOTED_SENSITIVE_KEY_SOURCE = `[A-Za-z0-9_. -]*(?:${SENSITIVE_WORD_SOURCES.join("|")})[A-Za-z0-9_. -]*`

/** Also treat a bare `key`/`keys`/`auth` segment as sensitive within a dotted key chain. */
const KEY_SEGMENT_SOURCE = `(?:${SENSITIVE_KEY_SOURCE}|(?:[A-Za-z0-9_.-]*[_.-])?(?:keys?|auth)(?:[_.-][A-Za-z0-9_.-]+)*)`
const QUOTED_KEY_SEGMENT_SOURCE = `(?:${QUOTED_SENSITIVE_KEY_SOURCE}|(?:[A-Za-z0-9_. -]*[ _.-])?(?:keys?|auth)(?:[ _.-][A-Za-z0-9_. -]+)*)`

const isSensitiveKey = (key: string): boolean => {
  // Same normalization as the name patterns: any separator run is one `_`.
  const lower = key.toLowerCase().replace(/[\s-]+/g, "_")
  const segments = lower.split(/[_.]/)
  if (segments.some((segment) => segment === "key" || segment === "keys" || segment === "auth")) return true
  // `auth` must be a whole segment, not a prefix (e.g. `author` is not secret).
  return SENSITIVE_KEY_WORDS.some((word) => word !== "auth" && lower.includes(word))
}

/** PEM blocks: `-----BEGIN ... PRIVATE KEY----- ... -----END ... PRIVATE KEY-----`.
 *  `PGP PRIVATE KEY BLOCK` is the one form with a trailing word after `PRIVATE KEY`. */
const PEM_BLOCK = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/g
/** A PEM header with no END line: a truncated log still carries key material, so the rest goes too. */
const TRUNCATED_PEM_BLOCK = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*/g

/** Well-known token shapes.
 *  A body whose class includes `-` takes no trailing `\b`: `-` is a non-word character, so at the
 *  end of a token there is no boundary before a space or end of string and the secret survived.
 *  Its quantifier is unbounded so the whole run is consumed; over-redaction is safe, a leak is not.
 *  Word-character-only bodies keep `\b`.
 *  The commit gate's parity test (`test/script/secret-scan.test.ts`) pins this inventory: a new
 *  provider shape here needs a fixture there, and the gate must flag it or document why not. */
export const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{8,}/g,
  /\bxapp-[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35,}/g,
  /\bya29\.[A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g,
  /\bhf_[A-Za-z0-9]{30,}\b/g,
  /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43,}/g,
  /\bhvs\.[A-Za-z0-9_-]{24,}/g,
  /\bdop_v1_[a-f0-9]{64}\b/g,
  // Provider prefixes whose bare token has no surrounding key name to lean on: a value pasted
  // into a command line, URL path or log line must still be scrubbed by its own shape.
  /\b(?:shpat|shpss|shpca|shppa)_[A-Za-z0-9]{16,}/g,
  /\bdckr_pat_[A-Za-z0-9_-]{16,}/g,
  /\bpypi-[A-Za-z0-9_-]{16,}/g,
  /\blin_api_[A-Za-z0-9]{16,}/g,
  /\bATATT[A-Za-z0-9_=-]{16,}/g,
  /\bSK[0-9a-fA-F]{32}\b/g,
  // Discord bot tokens are three dotted base64url segments: bot id, timestamp, HMAC. The id
  // segment is a snowflake's base64 and always starts with M or N, and the fixed segment lengths
  // keep an ordinary dotted identifier from matching.
  /\b[MN][A-Za-z\d]{23,25}\.[\w-]{6}\.[\w-]{27,}/g,
  // Telegram bot tokens ride in the URL path (`api.telegram.org/bot<id>:<secret>/...`), so no key
  // name is next to them. The id is 8-10 digits and the secret is a long base64url run.
  /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{30,}/g,
  // Capability URLs: the secret is the path itself, with no key name anywhere on the line.
  /\bhooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+/g,
  /\bwhsec_[A-Za-z0-9]{24,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bBasic\s+[A-Za-z0-9+/=]+/gi,
  // Any URL userinfo goes, password or not: `user:pass@`, `:pass@` (redis-style), a bare
  // `token@`, and a password containing `@`: all end at the last `@` before `/?#` (or `//` alone).
  /(?<=\/\/)[^\s/?#]+(?=@)/g,
]

/** A quoted value; either quote keeps escapes, so an escaped quote does not end the value early. */
const QUOTED_STRING_SOURCE = `"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'`
/** The auth scheme is part of the value, never the secret: `Bearer abc` redacts `abc`. */
const AUTH_SCHEME_SOURCE = `(?:(?:Bearer|Basic|Token|Bot)\\s+)?`
const VALUE_SOURCE = `${AUTH_SCHEME_SOURCE}(?:${QUOTED_STRING_SOURCE}|[^\\s"';,]+)`
/** An assigned value runs to the end of the line: INI and YAML plain scalars keep spaces and
 *  punctuation (`password = two words`, `password := x`, `password = a;b`), so stopping at the
 *  first space or separator leaked the tail. Over-redaction is safe; a leaked tail is not. */
const LINE_VALUE_SOURCE = `${AUTH_SCHEME_SOURCE}(?:${QUOTED_STRING_SOURCE}|[^\\r\\n]+)`
/** JSON `"sensitive_key": value`; either quote may delimit the key (`{'password': ...}` in a Python repr),
 *  and the quoted key may spell a word gap with a space (`"api key"`). */
const JSON_KEY_VALUE = new RegExp(`(["']${QUOTED_KEY_SEGMENT_SOURCE}["']\\s*:\\s*)(?:${QUOTED_STRING_SOURCE}|[^,}\\s][^,}]*)`, "gi")
/** Cookie headers carry session tokens under arbitrary names, so the whole value goes, not one pair. */
const COOKIE_HEADER = /((?:^|[\s"'])(?:set-)?cookie\s*:\s*)[^\r\n"']*/gi
/** curl-style basic-auth flag `-u user:pass` / `--user user:pass`. */
const BASIC_AUTH_FLAG = /(^|\s)(-u|--user)(=|\s+)[^\s"';,]+/g
/** CLI flag `--sensitive-key value` / `--sensitive-key=value`, shell `KEY=value`, `KEY: value`.
 *  The flag needs a real left boundary: without it `api-key = x` matched the tail `-key = x` as a
 *  short flag and redacted only the `=`, leaving the value. */
const FLAG_OR_ASSIGN = new RegExp(`(?<![\\w.-])(--?${KEY_SEGMENT_SOURCE}(?:=|\\s+))${VALUE_SOURCE}`, "gi")
const COLON_ASSIGN = new RegExp(`\\b(${KEY_SEGMENT_SOURCE}\\s*:\\s*)${LINE_VALUE_SOURCE}`, "gi")
const EQUALS_ASSIGN = new RegExp(`\\b(${KEY_SEGMENT_SOURCE}\\s*=\\s*)${LINE_VALUE_SOURCE}`, "gi")

/** Redact secrets in a free-form string. `extraPatterns` are user-configured regex sources. */
export function redactSecrets(text: string, extraPatterns: readonly RegExp[] = []): string {
  let out = text
  out = out.replace(PEM_BLOCK, REDACTED)
  out = out.replace(TRUNCATED_PEM_BLOCK, REDACTED)
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, REDACTED)
  out = out.replace(JSON_KEY_VALUE, (_match, prefix: string) => `${prefix}"${REDACTED}"`)
  out = out.replace(COOKIE_HEADER, (_match, prefix: string) => `${prefix}${REDACTED}`)
  out = out.replace(BASIC_AUTH_FLAG, (_m, lead: string, flag: string, sep: string) => `${lead}${flag}${sep}${REDACTED}`)
  out = out.replace(FLAG_OR_ASSIGN, (_match, prefix: string) => `${prefix}${REDACTED}`)
  out = out.replace(COLON_ASSIGN, (_match, prefix: string) => `${prefix}${REDACTED}`)
  out = out.replace(EQUALS_ASSIGN, (_match, prefix: string) => `${prefix}${REDACTED}`)
  for (const pattern of extraPatterns) out = out.replace(pattern, REDACTED)
  return out
}

/** Recursively redact a structured value. Sensitive keys drop their whole value. */
export function redactDeep(value: unknown, extraPatterns: readonly RegExp[] = []): unknown {
  if (typeof value === "string") return redactSecrets(value, extraPatterns)
  if (Array.isArray(value)) return value.map((entry) => redactDeep(entry, extraPatterns))
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? REDACTED : redactDeep(entry, extraPatterns)
    }
    return out
  }
  return value
}

/**
 * Compile user-configured regex sources; invalid patterns are dropped, never thrown.
 * A dropped pattern surfaces through `onError` first: without that trace the user's
 * redaction silently vanishes and capture is stored with the secrets they asked to
 * scrub. A throwing `onError` hook is fenced off, mirroring `loadConfig`.
 */
export function compileExtraPatterns(sources: readonly string[], onError?: (error: unknown) => void): RegExp[] {
  const out: RegExp[] = []
  for (const source of sources) {
    try {
      out.push(new RegExp(source, "gi"))
    } catch (error) {
      // An invalid user pattern must not take capture down.
      try {
        onError?.(error)
      } catch {
        // A throwing error hook must not break pattern compilation.
      }
    }
  }
  return out
}

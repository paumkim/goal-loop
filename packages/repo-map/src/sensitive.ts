/** High-confidence credential-bearing paths, checked before any file content is read. */
const SAFE_ENV_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template"])
const SENSITIVE_BASENAMES = new Set([
  ".envrc",
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".yarnrc",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
])
const SENSITIVE_DIRECTORIES = new Set([".aws", ".azure", ".gcloud", ".ssh"])
const SENSITIVE_SUFFIXES = [".jks", ".key", ".keystore", ".p12", ".pem", ".pfx"]

/** Path policy for context packing; safe env examples remain useful documentation. */
export const isSensitivePath = (path: string): boolean => {
  const segments = path.replaceAll("\\", "/").split("/").filter((segment) => segment.length > 0)
  const basename = (segments.at(-1) ?? "").toLowerCase()
  if (segments.some((segment) => SENSITIVE_DIRECTORIES.has(segment.toLowerCase()))) return true
  if (SAFE_ENV_EXAMPLES.has(basename)) return false
  if (SENSITIVE_BASENAMES.has(basename)) return true
  if (basename === ".env" || basename.startsWith(".env.") || basename.endsWith(".env")) return true
  if (/^(?:credentials|secrets)(?:[.-]|$)/.test(basename)) return true
  return SENSITIVE_SUFFIXES.some((suffix) => basename.endsWith(suffix))
}

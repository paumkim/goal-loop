/** Canonical name of the model-facing tool that uses a stored provider key. */
export const PROVIDER_API_TOOL_NAME = "goal_api_request"

/** One `@api:` directive line after parsing. The API key never appears in errors or notices. */
export type ProviderKeyDirective =
  | { readonly kind: "set"; readonly provider: string; readonly apiKey: string; readonly baseURL?: string }
  | { readonly kind: "list" }
  | { readonly kind: "remove"; readonly provider: string }
  | { readonly kind: "clear" }

export interface ParsedProviderKeyPrompt {
  /** Prompt text with every directive line removed; directives never reach the model. */
  readonly text: string
  readonly directives: readonly ProviderKeyDirective[]
  /** Safe, secret-free parse errors. The offending line is never echoed. */
  readonly errors: readonly string[]
}

/** Non-secret summary of one stored credential, safe to show to the model. */
export interface ProviderKeySummary {
  readonly provider: string
  readonly baseURL?: string
  readonly updatedAt: number
}

/** Decrypted credential for one request; kept inside the plugin process. */
export interface ResolvedProviderKey {
  readonly provider: string
  readonly apiKey: string
  readonly baseURL?: string
  readonly updatedAt: number
}

/** AES-256-GCM material persisted for one (session, provider) entry. */
export interface EncryptedProviderKey {
  readonly iv: string
  readonly tag: string
  readonly ciphertext: string
}

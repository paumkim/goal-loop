/** Public surface of the provider API credential feature (pure parsing, crypto and request shaping). */
export {
  API_DIRECTIVE_PREFIX,
  API_KEYS_DIR_ENV,
  PROVIDER_NAME_MAX_CHARS,
  normalizeProviderName,
  parseProviderKeyPrompt,
} from "./directive.ts"
export {
  MASTER_KEY_BYTES,
  PROVIDER_KEY_ALGORITHM,
  decryptProviderKey,
  encryptProviderKey,
  generateMasterKey,
  providerKeyAad,
} from "./crypto.ts"
export { REDACTED_VALUE, redactCredentials, safeErrorMessage } from "./redact.ts"
export {
  HTTP_METHODS,
  normalizeProviderBaseURL,
  parseProviderBaseURL,
  prepareProviderRequest,
  providerAuthHeaders,
  resolveProviderURL,
} from "./request.ts"
export type { HttpMethod, PreparedProviderRequest, ProviderApiRequestInput } from "./request.ts"
export { PROVIDER_API_TOOL_NAME } from "./types.ts"
export type {
  EncryptedProviderKey,
  ParsedProviderKeyPrompt,
  ProviderKeyDirective,
  ProviderKeySummary,
  ResolvedProviderKey,
} from "./types.ts"

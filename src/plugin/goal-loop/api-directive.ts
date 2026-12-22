/**
 * Prompt-side `@api:` handling and provider base URL lookup.
 *
 * The directive line is consumed in the prompt hook before the host persists the prompt: the key is
 * encrypted into the provider key store and the line is replaced by a short notice naming only the
 * provider. Malformed directives are stripped too, so a mistyped key never reaches the model.
 */
import type { Plugin } from "@opencode/plugin"
import { parseProviderKeyPrompt, PROVIDER_API_TOOL_NAME, safeErrorMessage } from "../../core/credentials/index.ts"
import type { ProviderKeyDirective, ProviderKeySummary } from "../../core/credentials/index.ts"
import { errorSignature } from "../../core/errors/index.ts"
import { isRecord } from "../../core/foundation/record.ts"
import type { ProviderKeyStore } from "../../runtime/provider-keys.ts"
import type { Logger } from "../../runtime/ports.ts"

export interface ApiPromptEvent {
  readonly sessionID: string
  prompt: { text?: string }
}

export interface ApiDirectiveDeps {
  readonly providerKeys: ProviderKeyStore
  /** Base URL from OpenCode's provider config when the directive did not name one. */
  readonly resolveProviderBaseURL?: (provider: string) => string | undefined | Promise<string | undefined>
  /** Probe mode is read-only: directives are stripped and refused, never stored. */
  readonly probe?: boolean
  readonly log?: Logger
}

export type ProviderBaseURLResolver = (provider: string) => string | undefined

/** Comparison form for provider ids and names: "9Router Go" and "9router-go" name the same provider. */
const providerMatchKey = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "")

/**
 * Find a provider's configured base URL from the host's model/provider catalog (`settings.baseURL`).
 * Matching is case-insensitive on the provider id or display name, ignoring punctuation/spacing.
 * A missing/foreign catalog shape reads as unknown rather than throwing.
 */
export function createProviderBaseURLResolver(ctx: Plugin.Context): ProviderBaseURLResolver {
  return (provider) => {
    const target = providerMatchKey(provider)
    if (target === "") return undefined
    let records: readonly unknown[]
    try {
      const model = (ctx as unknown as { model?: { provider?: { list?: () => readonly unknown[] } } }).model
      records = typeof model?.provider?.list === "function" ? model.provider.list() : []
    } catch {
      return undefined
    }
    for (const record of records) {
      if (!isRecord(record)) continue
      const info = record.provider
      if (!isRecord(info)) continue
      const id = typeof info.id === "string" ? providerMatchKey(info.id) : ""
      const name = typeof info.name === "string" ? providerMatchKey(info.name) : ""
      if (id !== target && name !== target) continue
      const baseURL = providerBaseURLFrom(info, record.models)
      if (baseURL !== undefined) return baseURL
    }
    return undefined
  }
}

function providerBaseURLFrom(info: Record<string, unknown>, models: unknown): string | undefined {
  const settings = isRecord(info.settings) ? info.settings : undefined
  if (typeof settings?.baseURL === "string" && settings.baseURL.trim() !== "") return settings.baseURL.trim()
  if (models instanceof Map) {
    for (const model of models.values()) {
      const modelSettings = isRecord(model) && isRecord(model.settings) ? model.settings : undefined
      if (typeof modelSettings?.baseURL === "string" && modelSettings.baseURL.trim() !== "") return modelSettings.baseURL.trim()
    }
  }
  return undefined
}

export function formatStoredProviders(summaries: readonly ProviderKeySummary[]): string {
  if (summaries.length === 0) return "No API credentials are stored for this session."
  const names = summaries.map((entry) => (entry.baseURL ? `${entry.provider} (${entry.baseURL})` : entry.provider))
  return `Stored API providers for this session: ${names.join(", ")}.`
}

async function applyDirective(sessionID: string, directive: ProviderKeyDirective, deps: ApiDirectiveDeps): Promise<string> {
  try {
    if (directive.kind === "list") return formatStoredProviders(await deps.providerKeys.list(sessionID))
    if (directive.kind === "remove") {
      const removed = await deps.providerKeys.remove(sessionID, directive.provider)
      return removed
        ? `Removed the API credential for provider "${directive.provider}".`
        : `No API credential was stored for provider "${directive.provider}".`
    }
    if (directive.kind === "clear") {
      const count = await deps.providerKeys.removeSession(sessionID)
      return `Removed ${count} API credential${count === 1 ? "" : "s"} for this session.`
    }
    // Only an explicit directive base URL is persisted; a host-configured one is resolved live at
    // request time so a provider config change is picked up without re-entering the key.
    const directiveBaseURL = directive.baseURL
    const knownBaseURL = directiveBaseURL ?? (await deps.resolveProviderBaseURL?.(directive.provider))
    const summary = await deps.providerKeys.put({
      sessionID,
      provider: directive.provider,
      apiKey: directive.apiKey,
      ...(directiveBaseURL !== undefined ? { baseURL: directiveBaseURL } : {}),
    })
    const baseNote = (summary.baseURL ?? knownBaseURL)
      ? ` Base URL: ${summary.baseURL ?? knownBaseURL}.`
      : ` No base URL is known for "${summary.provider}"; register one with @api: ${summary.provider} <https://...>: <key> or configure the provider in OpenCode.`
    return `API credential stored for provider "${summary.provider}" for this session.${baseNote} Use ${PROVIDER_API_TOOL_NAME} with provider "${summary.provider}"; the key is never shown to you.`
  } catch (error) {
    deps.log?.warn("goal API credential directive failed", { sessionID, error: errorSignature(error) })
    return `API credential directive failed: ${safeErrorMessage(error)}. The key was not stored.`
  }
}

/** Returns true when the prompt carried an `@api` directive and was rewritten. */
export async function handleApiDirective(event: ApiPromptEvent, deps: ApiDirectiveDeps): Promise<boolean> {
  const text = event.prompt?.text
  if (typeof text !== "string") return false
  const parsed = parseProviderKeyPrompt(text)
  if (parsed.directives.length === 0 && parsed.errors.length === 0) return false
  const notices = parsed.errors.map((error) => `@api directive ignored: ${error}`)
  if (deps.probe && parsed.directives.length > 0) {
    notices.push("API credentials cannot be stored in probe (read-only) mode.")
  } else {
    for (const directive of parsed.directives) notices.push(await applyDirective(event.sessionID, directive, deps))
  }
  const noticeText = notices.map((notice) => `[goal-loop] ${notice}`).join("\n")
  event.prompt.text = parsed.text === "" ? noticeText : `${parsed.text}\n\n${noticeText}`
  return true
}

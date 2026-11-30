/**
 * Show the provider's own words.
 *
 * No prefixing, no translation, no "friendly" rewrite. If the provider said
 * `You exceeded your current quota, please check your plan and billing details.`, that is exactly what a
 * caller prints. Use the classifier's `label` if a stable short tag is needed alongside it, never instead
 * of it.
 */
import type { ProviderSignal } from "./signal.ts"

/** The provider's message verbatim, else its raw body as text, else `""`. */
export function providerReason(signal: ProviderSignal): string {
  const message = signal.message
  if (typeof message === "string" && message.trim() !== "") return message
  const raw = signal.raw
  if (typeof raw === "string" && raw.trim() !== "") return raw
  if (raw !== undefined) {
    try {
      const json = JSON.stringify(raw)
      if (json !== undefined) return json
    } catch {
      // A circular or unprintable raw body falls through to the empty result rather than throwing.
    }
  }
  return ""
}

/** The provider's machine code when it gave one (`insufficient_quota`, `RESOURCE_EXHAUSTED`), else `""`. */
export function providerCode(signal: ProviderSignal): string {
  return signal.code ?? ""
}
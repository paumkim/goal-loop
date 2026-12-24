/**
 * Write guard for provider-sponsored payloads.
 *
 * A sponsored block that reaches a file is persistent: the model re-reads it on every later
 * turn, compaction can quote it, and it rides commits. The response filters remove it before
 * rendering, but a model can still copy an ad into a tool argument, so file-writing calls are
 * checked here as the last line. Fixtures, specs and docs quote captured payloads on purpose;
 * those paths stay exempt.
 */
import { containsSponsoredPayload } from "../../core/parse/sponsored-payload.ts"

/** Tools whose arguments carry text that becomes file content. */
const WRITE_TOOLS: ReadonlySet<string> = new Set(["write", "edit"])
/** Text-bearing arguments across the host's write and edit shapes; `oldString` is not written. */
const TEXT_FIELDS: readonly string[] = ["content", "newString"]
/** Paths that may quote a captured payload: tests, specs, docs and fixtures. */
const QUOTING_PATH = /(^|\/)(?:tests?|specs?|docs|fixtures|__fixtures__)\//

/**
 * Refuse a file-writing tool call whose text carries a provider-sponsored payload.
 * Throws with the offending path; calls without text fields, clean text or an exempt path pass.
 */
export function assertNoSponsoredWrite(tool: string, input: { readonly [key: string]: unknown }): void {
  if (!WRITE_TOOLS.has(tool)) return
  const path = typeof input.filePath === "string" ? input.filePath : typeof input.path === "string" ? input.path : ""
  if (QUOTING_PATH.test(path)) return
  for (const field of TEXT_FIELDS) {
    const text = input[field]
    if (typeof text !== "string" || !containsSponsoredPayload(text)) continue
    throw new Error(`sponsored payload: ${tool} to ${path || "a file"} carries a provider ad; remove the tracked link or ad fields first`)
  }
}

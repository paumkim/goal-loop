/** Whole-file packing with explicit path tags and a hard token budget. No chunking. */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { containedRepoPath } from "./containment.ts"
import { escapeContextAttribute, escapeContextText } from "./context-text.ts"
import { isSensitivePath } from "./sensitive.ts"
import { estimateTokens } from "./token.ts"
import type { PackOptions, PackResult } from "./types.ts"

const BINARY_PROBE_BYTES = 8192

const isBinary = (buffer: Buffer): boolean => buffer.subarray(0, BINARY_PROBE_BYTES).includes(0)

/** A file that does not fit the remaining budget is skipped whole, never split. */
export const packFiles = (root: string, paths: readonly string[], options: PackOptions): PackResult => {
  const included: string[] = []
  const skipped: string[] = []
  const header = options.header ? `${options.header.trimEnd()}\n\n` : ""
  const headerTokens = estimateTokens(header)
  if (headerTokens > options.budgetTokens) {
    throw new Error(`header exceeds token budget (${headerTokens} > ${options.budgetTokens})`)
  }
  let text = header
  for (const path of paths) {
    if (isSensitivePath(path)) {
      skipped.push(path)
      continue
    }
    let content: string
    try {
      const full = join(root, path)
      // Check the canonical target too: an in-root alias can hide a sensitive file.
      const contained = containedRepoPath(root, full)
      if (contained === undefined || isSensitivePath(contained)) {
        skipped.push(path)
        continue
      }
      const buffer = readFileSync(full)
      if (isBinary(buffer)) {
        skipped.push(path)
        continue
      }
      content = buffer.toString("utf8")
    } catch {
      skipped.push(path)
      continue
    }
    const body = content.endsWith("\n") ? content : `${content}\n`
    const block = `<file path="${escapeContextAttribute(path)}">\n${escapeContextText(body)}</file>\n`
    if (estimateTokens(text) + estimateTokens(block) > options.budgetTokens) {
      skipped.push(path)
      continue
    }
    text += block
    included.push(path)
  }
  const tokens = estimateTokens(text)
  return { text, included, skipped, tokens, truncated: skipped.length > 0 }
}

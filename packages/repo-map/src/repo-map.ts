/** Builds the live structural map: working-tree paths plus declaration signatures, no bodies. */
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { listRepoFiles } from "./git.ts"
import { detectLanguage, extractSymbols } from "./languages.ts"
import type { FileSymbol, RepoFile, RepoMap, RepoMapOptions } from "./types.ts"

/** A generated or minified file can be huge; skip its symbols rather than stall the map. */
const MAX_SYMBOL_FILE_BYTES = 1_000_000

export const buildRepoMap = (root: string, options: RepoMapOptions = {}): RepoMap => {
  const maxFiles = options.maxFiles ?? 2000
  const maxSymbolsPerFile = options.maxSymbolsPerFile ?? 40
  const paths = listRepoFiles(root)
  const files: RepoFile[] = []
  const symbols: FileSymbol[] = []
  let truncated = paths.length > maxFiles
  for (const path of paths.slice(0, maxFiles)) {
    const language = detectLanguage(path)
    let bytes = 0
    try {
      bytes = statSync(join(root, path)).size
    } catch {
      continue // Tracked but deleted in the working tree.
    }
    files.push({ path, language, bytes })
    if (!language || bytes > MAX_SYMBOL_FILE_BYTES) continue
    let content: string
    try {
      content = readFileSync(join(root, path), "utf8")
    } catch {
      continue
    }
    const found = extractSymbols(language, path, content)
    symbols.push(...found.slice(0, maxSymbolsPerFile))
    if (found.length > maxSymbolsPerFile) truncated = true
  }
  return { root, files, symbols, truncated }
}

export const groupSymbolsByPath = (symbols: readonly FileSymbol[]): Map<string, FileSymbol[]> => {
  const grouped = new Map<string, FileSymbol[]>()
  for (const symbol of symbols) {
    const list = grouped.get(symbol.path) ?? []
    list.push(symbol)
    grouped.set(symbol.path, list)
  }
  return grouped
}

/** Compact text form: one path line, then indented `kind name` lines. */
export const renderRepoMap = (map: RepoMap): string => {
  const grouped = groupSymbolsByPath(map.symbols)
  const fileCount = `${map.files.length} file${map.files.length === 1 ? "" : "s"}`
  const symbolCount = `${map.symbols.length} symbol${map.symbols.length === 1 ? "" : "s"}`
  const lines = [`# repo map: ${fileCount}, ${symbolCount}${map.truncated ? " (truncated)" : ""}`]
  for (const file of map.files) {
    lines.push(file.path)
    for (const symbol of grouped.get(file.path) ?? []) lines.push(`  ${symbol.kind} ${symbol.name}`)
  }
  return `${lines.join("\n")}\n`
}

/** Builds the live structural map: working-tree paths plus declaration signatures, no bodies. */
import { lstatSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { listRepoFiles } from "./git.ts"
import { containedRepoPath } from "./containment.ts"
import { escapeContextLine } from "./context-text.ts"
import { detectLanguage, extractSymbols } from "./languages.ts"
import { isSensitivePath } from "./sensitive.ts"
import type { FileSymbol, RepoFile, RepoMap, RepoMapOptions } from "./types.ts"

/** A generated or minified file can be huge; skip its symbols rather than stall the map. */
const MAX_SYMBOL_FILE_BYTES = 1_000_000

export const buildRepoMap = (root: string, options: RepoMapOptions = {}): RepoMap => {
  // Clamp at zero: slice(0, -1) would keep all-but-last instead of nothing.
  const maxFiles = Math.max(0, options.maxFiles ?? 2000)
  const maxSymbolsPerFile = Math.max(0, options.maxSymbolsPerFile ?? 40)
  const paths = listRepoFiles(root).filter((path) => !isSensitivePath(path))
  const files: RepoFile[] = []
  const symbols: FileSymbol[] = []
  let truncated = paths.length > maxFiles
  for (const path of paths.slice(0, maxFiles)) {
    const language = detectLanguage(path)
    const full = join(root, path)
    let bytes = 0
    try {
      bytes = statSync(full).size
    } catch {
      // stat follows links, so a dangling/looping symlink and an unreadable
      // directory component land here too. Only an lstat ENOENT proves the
      // tracked path is actually gone; anything else stays in the map,
      // flagged truncated, rather than vanishing as if deleted.
      try {
        bytes = lstatSync(full).size
      } catch (linkError) {
        if ((linkError as NodeJS.ErrnoException).code === "ENOENT") continue
        bytes = 0
      }
      files.push({ path, language, bytes })
      truncated = true
      continue
    }
    files.push({ path, language, bytes })
    if (!language || bytes > MAX_SYMBOL_FILE_BYTES) continue
    // A tracked symlink can resolve outside the repository or to a sensitive in-root file.
    const contained = containedRepoPath(root, full)
    if (contained === undefined || isSensitivePath(contained)) {
      truncated = true
      continue
    }
    let content: string
    try {
      content = readFileSync(full, "utf8")
    } catch {
      // Listed but unreadable (permissions, race with a delete): its symbols
      // are unknown, not absent, so the map is incomplete.
      truncated = true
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
    lines.push(escapeContextLine(file.path))
    for (const symbol of grouped.get(file.path) ?? []) lines.push(`  ${symbol.kind} ${escapeContextLine(symbol.name)}`)
  }
  return `${lines.join("\n")}\n`
}

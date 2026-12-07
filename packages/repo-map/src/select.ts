/**
 * Deterministic file selection: changed files first, then their import neighbours,
 * then query matches against paths and symbol names.
 */
import type { Selection, SelectionInput } from "./types.ts"

const queryTerms = (query: string): string[] => {
  const terms = query.toLowerCase().match(/[a-z0-9_$.-]{3,}/g) ?? []
  return [...new Set(terms)]
}

export const selectFiles = (input: SelectionInput): Selection => {
  const known = new Set(input.files.map((file) => file.path))
  const scores = new Map<string, number>()
  const reasons = new Map<string, string[]>()
  const bump = (path: string, score: number, reason: string): void => {
    if (!known.has(path)) return
    scores.set(path, (scores.get(path) ?? 0) + score)
    const list = reasons.get(path) ?? []
    if (!list.includes(reason)) list.push(reason)
    reasons.set(path, list)
  }

  const importers = new Map<string, string[]>()
  for (const [path, dependencies] of input.importsByPath) {
    for (const dependency of dependencies) {
      const list = importers.get(dependency) ?? []
      list.push(path)
      importers.set(dependency, list)
    }
  }

  for (const path of input.changed) bump(path, 100, "changed")
  for (const path of input.changed) {
    for (const importer of importers.get(path) ?? []) bump(importer, 40, "imports changed")
    for (const dependency of input.importsByPath.get(path) ?? []) bump(dependency, 30, "imported by changed")
  }

  const terms = queryTerms(input.query)
  if (terms.length > 0) {
    for (const file of input.files) {
      const lowerPath = file.path.toLowerCase()
      const pathMatches = terms.filter((term) => lowerPath.includes(term))
      if (pathMatches.length > 0) bump(file.path, 10 * pathMatches.length, `path:${pathMatches.join(",")}`)
      const symbols = input.symbolsByPath.get(file.path) ?? []
      const symbolMatches = terms.filter((term) => symbols.some((symbol) => symbol.name.toLowerCase().includes(term)))
      if (symbolMatches.length > 0) bump(file.path, 15 * symbolMatches.length, `symbol:${symbolMatches.join(",")}`)
    }
  }

  const limit = Math.max(0, input.maxFiles)
  // Equal scores tiebreak by code-unit order, not localeCompare: ICU collation
  // is locale-dependent and disagrees with the code-unit fallback below.
  const ranked = [...scores.entries()]
    .sort(([pathA, scoreA], [pathB, scoreB]) => scoreB - scoreA || (pathA < pathB ? -1 : pathA > pathB ? 1 : 0))
    .slice(0, limit)
  let paths = ranked.map(([path]) => path)
  if (paths.length === 0) {
    paths = input.files
      .slice(0, limit)
      .map((file) => file.path)
      .sort()
  }

  const selectedReasons = new Map<string, readonly string[]>()
  for (const path of paths) selectedReasons.set(path, reasons.get(path) ?? ["fallback"])
  return { paths, reasons: selectedReasons }
}

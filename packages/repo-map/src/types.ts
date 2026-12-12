/** Shared data shapes for the live repo map and context packer. */

export type LanguageId = "typescript" | "python" | "go" | "rust"

export type SymbolKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "const"
  | "enum"
  | "method"
  | "struct"
  | "trait"
  | "namespace"

/** One file in the working tree, tracked or untracked but not ignored. */
export interface RepoFile {
  readonly path: string
  readonly language: LanguageId | null
  readonly bytes: number
}

/** One top-level declaration extracted from a file. */
export interface FileSymbol {
  readonly path: string
  readonly name: string
  readonly kind: SymbolKind
  readonly line: number
}

/** A live structural index of the working tree: paths plus declaration signatures. */
export interface RepoMap {
  readonly root: string
  readonly files: readonly RepoFile[]
  readonly symbols: readonly FileSymbol[]
  readonly truncated: boolean
}

export interface RepoMapOptions {
  readonly maxFiles?: number
  readonly maxSymbolsPerFile?: number
}

export interface SelectionInput {
  readonly files: readonly RepoFile[]
  readonly symbolsByPath: ReadonlyMap<string, readonly FileSymbol[]>
  readonly importsByPath: ReadonlyMap<string, readonly string[]>
  readonly changed: readonly string[]
  readonly query: string
  readonly maxFiles: number
}

export interface Selection {
  readonly paths: readonly string[]
  readonly reasons: ReadonlyMap<string, readonly string[]>
}

export interface PackOptions {
  readonly budgetTokens: number
  readonly header?: string
}

export interface PackResult {
  readonly text: string
  readonly included: readonly string[]
  readonly skipped: readonly string[]
  readonly tokens: number
  readonly truncated: boolean
}

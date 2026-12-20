# packages/repo-map/

**repo-map** — a live structural index and whole-file context packer for coding agents.
No vector database, no chunking, no re-indexing: every query reads the working tree as it is.

## Why zero-index

An embedding index is a second copy of the repository, and it is stale the moment you edit a
file. This package keeps no copy. It walks `git ls-files --cached --others --exclude-standard`
(tracked **and** untracked-but-not-ignored files), extracts declaration signatures on the fly,
and packs whole files straight from disk.

The 4M-token window is what makes whole-file packing practical: a file is never split, so the
model always sees complete context. The budget is still enforced, because a big window is a
ceiling, not a target.

## Commands

```bash
# Live structural map: paths + declaration signatures, no bodies.
bun packages/repo-map/src/cli.ts map

# Select files for a task (changed files, their import neighbours, query matches).
bun packages/repo-map/src/cli.ts files --query "coordinator lease merge"

# Pack whole files as XML-escaped text inside <file path="..."> tags under a token budget.
bun packages/repo-map/src/cli.ts pack --query "coordinator lease merge" --budget 200000

# Include the map as a header, and get machine-readable output (`map` field).
bun packages/repo-map/src/cli.ts pack --query "repo map" --map --json
```

Options: `--root <dir>`, `--query <text>`, `--budget <tokens>`, `--max-files <n>`,
`--no-diff`, `--map`, `--json`, `-h`.

The `bin/repo-map.mjs` wrapper exposes the same CLI as `repo-map` when the package is linked.

## How selection works

1. **Changed files** (uncommitted edits, staged changes, untracked files) score highest.
2. **Import neighbours**: files that import a changed file, then files it imports.
3. **Query matches** against path segments and symbol names.
4. Ties sort by path, so output is deterministic. On a clean tree with no query the first
   files by path are selected as a predictable fallback.

A model-based selector can replace the heuristic without touching the packer: feed the repo
map and prompt to a cheap model, then call `packFiles` with its answer.

## Library

```ts
import { buildRepoMap, renderRepoMap } from "./src/repo-map.ts"
import { buildImportGraph } from "./src/imports.ts"
import { selectFiles } from "./src/select.ts"
import { packFiles } from "./src/pack.ts"
```

## Limits

- Symbol extraction is line-oriented, not a parser: it catches top-level declarations for
  TypeScript/JavaScript, Python, Go and Rust. Unknown languages still appear in the map as
  paths, and the packer still sends their whole files.
- Import resolution covers relative TypeScript paths, tsconfig-style aliases resolved from the
  repo root, dotted Python modules, Go packages named under the root `go.mod` module path
  (expanded to every `.go` file in the package directory), and Rust `crate`/`self`/`super` paths
  resolved to the module file under the crate's `src/` tree. External packages are ignored.
- Token counts use a 4-characters-per-token estimate, deliberately conservative for budgeting.
- Text output escapes repository-controlled paths, symbols and file bodies: XML metacharacters and
  quotes cannot forge file tags, and line breaks cannot add map or `files` output rows. JSON output
  remains structured and uses JSON escaping.
- An over-budget header is rejected instead of being emitted; a file that does not fit the
  remaining budget is skipped whole, never split; `--json` lists what was skipped.
- Credential-bearing paths are omitted from the map and skipped by the packer before reading:
  `.env` variants (except `.env.example`, `.env.sample` and `.env.template`), common credential
  files, SSH/cloud configuration directories, and private-key suffixes. Direct `packFiles` calls
  enforce the same policy.

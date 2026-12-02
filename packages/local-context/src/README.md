# packages/local-context/src/

Local-context daemon + read-only retrieval.

| File | What it is |
| --- | --- |
| `cli.ts` | `local-context` CLI: daemon / recent / search / get / mcp / emit-shell / shell-hook / status. |
| `daemon.ts` | One process: async capture tasks + single async writer; Unix-socket listener; graceful shutdown; safe socket recreation. |
| `events.ts` | Event model; defensive shell-telemetry JSON parsing; timestamp parsing; fs event builder. |
| `watcher.ts` | Recursive fs watcher; per-path debounce; kind resolution; no content capture. |
| `ignore.ts` | Default + `.local-contextignore` ignore rules; sensitive-file skipping. |
| `redact.ts` | Secret redaction (tokens, keys, passwords, PEM, `KEY=value`, JSON keys, URLs); `redactDeep`; user patterns. |
| `repo.ts` | Git repo root + branch detection (read-only; worktree aware). |
| `store.ts` | SQLite WAL; FTS5; one async writer; read-only open; recent/search/get; payload cap. |
| `retrieval.ts` | Bounded compact-JSON shaping; hard caps; `truncated`; `since`; data-not-instructions. |
| `limits.ts` | Hard caps (limit 20, snippet, total output, payload, socket line). |
| `paths.ts` | XDG dirs; socket + db + config locations; `PrivateTmp`-safe socket. |
| `config.ts` | Optional `config.json`: `watchRoots`, `redactPatterns`. |
| `mcp.ts` | Minimal read-only MCP stdio server: `recent_context`, `search_context`, `get_event`. |
| `index.ts` | Re-exports. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

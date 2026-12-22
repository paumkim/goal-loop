## Research-first prompt schema

The `research-first` prompt's machine-readable finding schema now allows optional `dedupeKeys` and `related` fields, matching the parser and backlog storage contract (`id`, `title`, `finding`, `improvement`, `evidence` remain required). This removes the prompt/parser mismatch that prevented automated research-first findings from supplying dedupe keys.

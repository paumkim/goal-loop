### Follow-up (work-flow-doc-truth) — work-flow documentation matches the fail-closed resolver and CLI.

The README now uses in-root relative pentest targets and states that absolute or escaping targets are rejected, unknown flow names fall back to maintain, and malformed config or invalid pentest/REA selections fail closed. This supersedes the older `pentest-work-flow` and `goal-loop-flow-cli` anchor wording that accepted absolute paths and treated malformed config as maintain; runtime behavior is unchanged. Pinned by `test/release/cli-installer.test.ts`.

### Follow-up (workspace-refresh-failure-surfaces) — an unreachable workspace file no longer aborts the whole refresh.

`refreshAgentsPointer` (`src/core/foundation/workspace-refresh.ts`) rewrote the AGENTS.md maintenance block with an unguarded `writeFileSync`, so a read-only AGENTS.md threw out of `refreshWorkspaceScaffold`: the outer catch in `ensureStartupScaffold` reported one opaque `workspace refresh failed` note and the run ended before the manifest write and every later entry. The pointer write now reports `AGENTS.md: could not be refreshed (…), left unchanged` like its read sibling, and the rest of the refresh (including the manifest write) still runs. The managed-entry inspect catch (`lstat` failing with a non-absence error, e.g. ELOOP through a symlink loop) is pinned with its own trace test. A writable workspace is unchanged.

Pinned by `test/core/workspace-refresh.test.ts`.

# Workspace refresh AGENTS.md symlink safety

Workspace refresh now inspects `AGENTS.md` with `lstat` before reading or writing its maintenance block. A symlink is left unchanged and reported in the refresh notes, so refreshing the pointer cannot overwrite the symlink target. Paths that cannot be inspected are also left unchanged with a note; missing paths remain silent. `test/core/workspace-refresh.test.ts` proves that the target bytes and symlink are preserved.

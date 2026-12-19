# Rename-safe invariant change detection

Changed-path collection now uses Git's `--no-renames` for both status and committed diffs. A rename therefore reports deletion and addition paths, preserving the old `src/` or `bin/` path for invariant-sweep; regression tests cover staged and committed source-to-doc renames.

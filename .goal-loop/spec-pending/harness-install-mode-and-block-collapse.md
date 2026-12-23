## Harness install mode and duplicate block handling

Rewriting an existing file during harness install or uninstall keeps its permission bits instead of resetting to the process default. Find-all block scanning returns every well-formed marker pair: install replaces the first and removes later duplicates, uninstall removes every pair and only the separator newlines install added. Pinned by `packages/harness/test/install.test.ts`.

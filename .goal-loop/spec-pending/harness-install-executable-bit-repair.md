## Harness install executable bit repair
Reinstalling an executable install-plan file whose content is already current still restores a missing execute bit instead of reporting unchanged and leaving the installed hook non-executable. Pinned by `packages/harness/test/install.test.ts`.

---
slug: hygiene-source-symlinks
---

Fix: clean-code hygiene refuses changed source symlinks in coordinator submit and the merged-tree checklist, preventing outside-file or sensitive-alias reads while preserving the existing loop/dangling-link failures and `--no-hygiene` submit override.

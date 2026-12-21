# Adopt project boundary checker

Workspace refresh now treats `script/check-boundaries.mjs` as project-owned when its bytes differ from the starter, even if the manifest records the on-disk hash. A custom or real boundary check stays unchanged with no backup or update; freshly seeded starter files are still recorded.

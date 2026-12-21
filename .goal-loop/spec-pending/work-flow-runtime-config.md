# Work-flow runtime config separation

Flow selection is stored in ignored `.goal-loop/coordinator/work-flow.json` at the coordinator root, shared by linked worktrees. The tracked `.goal-loop/coordinator/config.json` is no longer written by `goal-loop flow`; existing flow keys there remain a read-only fallback. Pentest and REA targets still resolve against the session project root.

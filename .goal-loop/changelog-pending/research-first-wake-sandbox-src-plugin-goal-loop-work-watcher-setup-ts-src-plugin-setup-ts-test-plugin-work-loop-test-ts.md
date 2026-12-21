---
slug: research-first-wake-sandbox-src-plugin-goal-loop-work-watcher-setup-ts-src-plugin-setup-ts-test-plugin-work-loop-test-ts
---

Fix: research-first implementation wakes now explicitly clear the research-only sandbox when synthetic wakes bypass the prompt hook. Research retries remain read-only, while the implementation phase regains edit, shell, and claim tools instead of repeatedly researching Kilo sources.

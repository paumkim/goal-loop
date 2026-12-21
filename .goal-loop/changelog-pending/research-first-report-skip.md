---
slug: research-first-report-skip
---

Fix: research-first flow — a successfully filed research finding now always reaches the
work watcher via `onSessionReport`, even when the research mode was deactivated mid-capture
by a wake prompt. Previously the post-filing generation check caused an early return that
skipped `onSessionReport`, leaving the flow fallback unset and restarting research on the
next wake instead of transitioning to implementation.

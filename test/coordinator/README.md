# test/coordinator/

Files in `test/coordinator`.

| File | What it is |
| --- | --- |
| `bootstrap.test.ts` | — |
| `coordinator-auto-protocol.test.ts` | — |
| `coordinator-changelog-fold.test.ts` | — |
| `coordinator-concurrency-audit.test.ts` | — |
| `coordinator-lease-races.test.ts` | — |
| `coordinator-merge-safety.test.ts` | — |
| `coordinator-peers.test.ts` | The room protocol: `identify` registers a live agent's messaging address on its own lease, and `peers` reports who else is present without writing… |
| `coordinator-submit-scope.test.ts` | — |
| `coordinator-wait.test.ts` | — |
| `coordinator-wake-recovery.test.ts` | — |
| `coordinator.test.ts` | — |
| `git.test.ts` | A throwaway directory that is removed when the test ends. |
| `msg-send-truthful.test.ts` | A judge that cannot reply must not leave the asking session believing it was notified of a reply. |
| `peer-parents.test.ts` | Parent links are delivered by session.created in the real host; the stub only serves pre-plugin sessions. |
| `priority-two-fifo-order.test.ts` | — |
| `standby-reentrancy.test.ts` | Two 2s standby ticks overlapping on slow storage must produce exactly one merge-turn wake. |
| `worktree-dir-rename.test.ts` | Workstream: worktrees/ -> worktree/. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

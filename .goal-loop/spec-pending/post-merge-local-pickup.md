# Post-merge local pickup

A local goal-loop merge now picks up the landed runtime without a manual `goal-loop update` or OpenCode restart. After `coordinator merge-next` finishes the lease and releases the merge lock, `post_merge_local_pickup` runs from the main checkout. It inspects only the merged diff against the pre-merge dev tip; docs-only merges do nothing.

When `bin/goal-loop.mjs` changed, the coordinator invokes the landed CLI module's existing exported `update()` with `selfPath` set to the installed standalone copy (`$GOAL_LOOP_BIN_DIR/goal-loop`, else `$HOME/.local/bin/goal-loop`). This reuses the existing atomic, smoke-tested CLI refresh and local-checkout source without modifying `bin/goal-loop.mjs` or moving the plugin pin. Update mode `off` still suppresses the refresh. The expected local-checkout exit code from `update()` is not treated as a pickup failure.

For any merged goal-loop runtime path (`src`, plugin entry files, `dist`, coordinator/harness packages, `package.json`, or the CLI), the coordinator then calls the already-running OpenCode server's `POST /api/location/reload` using the same authenticated `service*.json` registrations as the session roster. The request is bounded to 10 seconds and best-effort: no registration, an older server, or a failed response only prints a warning. `COORDINATOR_SKIP_LOCAL_PICKUP=1` disables the whole pickup. Pickup runs in a subshell from the main checkout because `merge-next` may have been invoked from the worktree it just removed.

Pinned by `test/coordinator/post-merge-pickup.test.ts` and `packages/coordinator/test/opencode-sessions.test.ts`.

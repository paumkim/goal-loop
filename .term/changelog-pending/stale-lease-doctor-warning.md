<!-- behavior-change: stale-lease-doctor-warning — `coordinator doctor` warns on a claimed lease whose last claim/heartbeat/submit activity is older than 24h, naming the exact `coordinator release <slug>` and `coordinator claim <slug> --force` recovery commands; it never releases a lease that could be live. -->

A claimed lease left behind by a dead session keeps its worktree forever, and nothing surfaced it.
`coordinator doctor` now reports each claimed lease idle past a 24h TTL as a warning (never a
failure, and it writes nothing) with both recovery commands: `coordinator release <slug>` to
abandon the lease, or `coordinator claim <slug> --agent <you> --paths <scope> --force` to take it
over. A fresh claim stays green with a `claimed-lease-fresh` check.

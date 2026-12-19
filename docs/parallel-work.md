# Parallel work: how multiple agent sessions share one repo

One clone, many sessions. Each session works in its own git worktree on its own branch.
The coordinator (`packages/coordinator/bin/coordinator`) hands out leases and lands merged
work on `dev`. Plain git underneath. No GitHub. Bun only.

The rules below are enforced by the binary, not by trust.

## The loop

1. `coordinator claim <task> --agent <you> --paths <scope>` claims a lease and creates
   `wt/<slug>` plus `worktree/wt-<slug>`. `--paths` is a comma-separated scope:
   `packages/coordinator/**`, `src/core/foundation/types.ts`, `test`, `.`. A `**` suffix matches the
   whole subtree; a bare path matches the file or the directory it names. Scopes are repo-relative
   and normalized (`./x`, `x/.`, `x//y` and `x/` all mean `x`); an absolute path or a `..` segment
   is refused at claim time because it can never match a committed path.
   Claiming an existing lease, or paths overlapping a live lease's scope, needs `--force`.
   Overlaps against already-merged (`done`) leases never block. A claimed lease can widen
   its scope in place with `coordinator claim <task> [--agent <you>] --add-paths <extra scope>`:
   the claimed paths stay, the extra scope is unioned onto them, and the overlap check still
   runs against live leases — no `--force` and no forced-overlap record unless `--force` is
   also given. Only a `claimed` lease widens.
2. Work in `worktree/wt-<slug>` on branch `wt/<slug>`. Never work in the main checkout.
   Never commit `dev` or `main` directly.
3. Commit as you go. Commits are checked against your claimed paths at submit time.
   Files outside your claim fail `submit`; the refusal prints the exact
   `claim --add-paths <offending files>` command (and the re-claim command for the widened
   path set) so the fix is copy-paste. Override with `submit --force`; the override is
   logged to your lease record (`forcedScope`, `forcedScopeAt`, `forcedScopeFiles`).
4. `coordinator submit` marks the lease submitted when your commits stay inside your claim.
   Changed source files run the clean-code hygiene script first; findings refuse the submit
   (`--no-hygiene` skips it, and the merge checklist still gates the merged tree).
   The queue is FIFO by `submittedAt`. `coordinator queue` shows positions, wait times and a
   rough ETA; `coordinator status --json` shows **active** leases (non-`done`) with their worktree path,
   uncommitted-file count and whether a merge is in progress, plus a `summary` of submitted/done/active/total
   counts. Pass `--all` to include historic `done` leases. **`submit` makes work merge-ready, not merged.**
4a. `coordinator release <slug>` abandons a claimed lease that will never be submitted (an
   idle or dead claim). The lease flips to done — it stops blocking overlapping claims and
   stops warning in merge preflight — and its worktree is removed. Nothing is deleted:
   uncommitted bytes go to `refs/coordinator/saved/<slug>-<ts>` and a branch with unique
   commits is kept, with the command to rebuild its worktree printed. A lease that still
   holds unsubmitted work needs `release --force`; a submitted lease is refused (use
   `merge-next` or `merge-abort`). Releasing a done lease is a no-op.
4b. `coordinator land [--wait] [--force] [--no-hygiene]` runs the whole landing chain from the lease worktree:
   it submits the current lease, runs `merge-next` from the main checkout (with `--wait` when asked),
   then prints that lease's status as JSON. A lease already submitted (for example after a failed merge
   gate) is not re-submitted: land retries its merge, the recovery `merge-next` itself prints. `--force`
   and `--no-hygiene` are forwarded to `submit` only; `merge-next`'s
   FIFO override is never implicit. The individual commands below stay available for diagnosis.

5. **The submitting agent runs `coordinator merge-next`** from the main repo when their lease is ready/next (unless a designated integrator/process is explicitly assigned). Do not wait on an unspecified other actor. Before running it: `queue/status --json` shows your lease submitted and next/unblocked; the worktree has no uncommitted changes and the branch tip contains all intended commits; the main checkout is acceptable for merge-next (exempt `.goal-loop/coordinator/state.json` dirt is fine — never hand-edit `dev`). Run the sanctioned path (`merge-next` trial-merge + gate), never `git merge`/commit to `dev` or `main`. "Done"/merged evidence comes from `merge-next` succeeding for that lease.
   `coordinator merge-next` merges the oldest submitted lease into `dev`:
   - builds `merge-check-<slug>-<ts>` from `dev` inside a dedicated
     `worktree/wt-merge-check-<slug>-<ts>` worktree (never the main checkout),
   - runs `bun script/gate/spec-check.ts` on the merged tree as an early preflight — unless the
     gate itself already includes it (`bun run check` chains `check:spec` in this repo), in which
     case the standalone run is skipped so the suite runs once under the lock, not twice. Counts
     are COMPUTED at gate time, nothing is stored in SPEC.md, so there is no marker to hand-bump
     or re-count,
   - folds per-slug notes from `.goal-loop/changelog-pending/<slug>.md` into `docs/changelog.html`
     and deletes them,
   - runs `bun script/gate/docs-auto.ts <slug> <dev-tip>` on the merged tree: inserts a factual
     `<!-- behavior-change: <slug> — ... -->` note when no `behavior-change: <slug>` exists
     (agent-authored notes and folded pending notes win, never duplicated) and ensures a balanced
     per-slug `<!-- workstream:<slug>:start/end -->` anchor in SPEC.md inside
     `<!-- per-slug-workstreams:start/end -->` without rewriting existing prose (and archives the
     oldest per-slug blocks to `specs/archive/workstreams.md` when SPEC.md exceeds its 2,070-line cap); commits the result
     on the scratch branch; disable with `COORDINATOR_SKIP_DOCS_AUTO=1`,
   - then regenerates page stamps (`bun script/gate/docs-watch.ts once`),
     committing the result on the scratch branch — parallel agents never edit the shared page,
   - with `--wait`, drains the merge lock, then auto-rebases a stale target onto the current
     dev in a throwaway worktree, advances the branch ref and lands it; if a peer merge takes
     the lock after the drain (typically during the FIFO wait), `--wait` waits it out and
     retries the acquisition instead of failing to a manual re-run — the merged-tree gate
     below is the only check run (no separate gate on the rebased tree); a conflict or red
     gate aborts with `dev` untouched,
   - lands leases FIFO: a non-head lease is refused unless `--force`, or `--wait-for-turn`
     waits (bounded by `COORDINATOR_WAIT_FOR_TURN_TIMEOUT`, default 300s) until it is head,
   - refuses a worktree whose HEAD drifted past the submitted branch tip (post-submit commits must be
     discarded with `git -C <wt> reset --hard <branch>`; a submitted lease cannot be re-submitted); uncommitted bytes are preserved as a saved ref, never merged,
   - prints a preflight: what the merge touches, which in-flight lease overlaps it, and a
     `SEMANTIC-RISK` hard block when another active lease shares a code/test module (e.g. `src/core`) even without
     a literal path overlap — refactor the shared coupling or resolve the affected leases before landing;
     `--force` does not bypass the block. A peer that is already submitted and queued BEHIND this merge is
     a warning, not a block: FIFO lands this merge first and the peer rebases and re-runs its checks after,

   - runs the gate (`bun run check`) on the merged result and the advancement checklist; the
     record includes a before/after advancement comparison (tests, bloat, codequality and
     prompt-budget metrics, improved vs needs-improvement) printed by merge-next and readable
     later with `coordinator checklist`. Red gate: `dev` untouched,
     exact recovery printed. Green gate: `dev` fast-forwards onto the merged result,
     a post-merge health line reports landed-tree cleanliness (counts were computed at the gate),
     your lease flips to done, your worktree is removed.
   - With `--review`, it stops after the green gate and prints the exact command to finish
     (`git merge --ff-only <scratch>`) or discard (`coordinator merge-abort <slug>`);
     after you fast-forward by hand, `coordinator merge-done <slug>` records the lease done.

## The room protocol: shared awareness, separate workspaces, explicit turns

Two agents in one repo can know they are in the same room without sharing a mutable
buffer. The coordinator already enforces the last two parts; `identify` and `peers`
add the first. Nothing here creates a second registry — the roster is derived from
live leases plus the merge lock, so it cannot drift from the allocator.

1. **See who is here.** `coordinator peers` prints a read-only roster of live agents:
   slug, agent, messaging session id (when registered), claimed paths, status and
   FIFO turn. `coordinator peers --json` is the machine-readable form. It takes no
   lock and writes no state, so it is safe to call while another agent is merging.
   From a `wt/<slug>` worktree it also reports `self`; from the main checkout
   `self` is null. Your address is registered automatically: when a `claim`
   succeeds the plugin calls `coordinator identify` with the running session id,
   so peers can reply with `goal_msg_send` without a manual step. You can still
   run `coordinator identify <session-id>` from the worktree (or with `--slug`
   from the main checkout) to override it. One session id per live lease: a
   duplicate is refused because two leases sharing an inbox cross-wire replies
   and hide a participant.
   **Say what you are doing.** `claim` and `submit` stamp `activityAt` and a
   truthful note on the lease automatically. Use `coordinator heartbeat --note "<text>"`
   (`--slug <lease>` from the main checkout) to replace it with something more
   specific; a bare `heartbeat` refreshes the time and keeps the last note.
   `peers` shows it per agent, so a collaborator can see both who is here and
   what each is doing in one command. The roster header splits the room into
   **active** (claimed — being worked) and **idle** (submitted — queued for merge).
2. **Stay in your own room.** Each lease owns a worktree and a path scope. Read a
   peer's `paths` before touching a file they claimed; overlapping live claims are
   rejected at `claim` time. Never write into another agent's worktree, and never
   edit the main checkout while a merge is running.
3. **Take turns without extra turns.** `peers` shows submitted agents with their FIFO `turn`
   and whether a merge holds the lock. After `submit`, keep the same turn and run
   `merge-next --wait --target <slug>` from the main repo, then `status --json --all`.
   `merge-next --wait` blocks in place when another agent is ahead or a merge is active,
   and automatically takes this lease when it reaches the FIFO head; no ending the turn,
   `merge-status` pre-check, or agent message is needed. A completed
   `merge-next` is not enough by itself: `status --json --all` must show the lease done.
   If a session goes idle or ends before its merge completes, the plugin may send one
   recovery merge command to the real session id registered by `coordinator identify`.
   The wake lands only in an idle session: while the session is still executing, or still
   holds a running shell or subagent (for example the `merge-next --wait` it is blocked
   in), the watcher stays silent and re-checks on a later tick — an active session
   resumes on its own and needs no second steer.
   `coordinator recover [--json]` reports that same due lease with the exact command;
   it is read-only and never touches dev. You still own `merge-next`, and you never
   merge or commit to dev by hand.
   Never re-claim a lease that merely disappeared from the roster during a merge —
   see "Reading state during a peer's merge" below; check `mergeInProgress` first.

The ceremony exists because mutual awareness alone is not coordination. Two agents
that merely know each other is present tend to deadlock on politeness ("you go
first"), duplicate the same work, or agree too quickly on a shared wrong premise.
An explicit roster, an owned workspace and an ordered merge turn replace those
implicit guesses with facts.

## Uncommitted bytes are safe

Any path that deletes a worktree first stashes the non-exempt dirt — gitignored files
included — into `refs/coordinator/saved/<slug>-<epoch>` (a real stash commit) and prints
recovery commands, e.g.
`git stash apply refs/coordinator/saved/<slug>-<epoch>`. The exempt dirt is
`.goal-loop/coordinator/state.json` plus reproducible generated output (`node_modules`,
coverage reports, docs-watch's state cache and log): claim and submit leave state.json dirty
by design and the merge flow restores it, while generated output is rebuilt, not saved. A
project that tracks one of those paths keeps it in the saved ref. Your uncommitted work never
vanishes with a worktree.
`coordinator doctor` reports how many such refs exist, and `coordinator saved` lists every
one (newest first) with its recovery command, so preserved work stays discoverable long after
the recovery message scrolled away; neither ever deletes them.

## Worktree directory: `worktree/` (legacy `worktrees/`)

The default directory is `worktree/` — the coordinator's `WORKTREE_DIR` default, the
`worktreeDir` value in `.goal-loop/coordinator/config.json`, and the scaffold/gitignore rule.
Repos upgraded from `worktrees/` keep working: an old config value or an old lease `worktree`
path is honoured and produces one warning per repo. `coordinator migrate-worktree-dir
[--dry-run]` moves the physical directory to the configured dir, runs `git worktree repair`
so git's linked-worktree records follow, rewrites `config.json` and every lease path, and
clears the warning marker. It refuses while any active (`claimed`/`submitted`) lease still
points into `worktrees/`, so it never disturbs another session's live worktree — re-run after
those leases land. Both directory names stay gitignored until the move completes.

When a live lease cannot be waited for, `coordinator migrate-worktree-dir --with-live-leases`
performs the same move but leaves a `worktrees -> worktree` compatibility symlink and does not
rewrite the blocked leases' records: their old paths keep resolving exactly as before, while
new worktree checkouts and git's repaired records use `worktree/`. The symlink is temporary — remove it
once those leases land.

## Merge-status recommendation is automatic

`coordinator merge-status` is a read-only view of the **existing** merge lock — it never takes
the write lock and never changes state. It prints JSON:

```json
{"mergeInProgress":false,"holder":null,"ageSeconds":0,"recommendation":"clear — no merge in progress; you may claim, submit, or merge-next"}
```

`claim` and `submit` print this recommendation themselves, and `submit` queues immediately
during a live merge instead of waiting out the holder: it reads the lease from the merge's
pre-merge state snapshot and replays the full record over the reset copy, so the peer's
restore union keeps it submitted — you no longer have to remember to check first. `merge-next` still
self-enforces the lock; use `coordinator merge-next --wait` to drain it instead of waiting by hand.
When `mergeInProgress` is `true` and you are doing something else, follow `recommendation`: wait
with `coordinator await-merge [--timeout SECONDS]` (polls the same flock, prints the final status
as JSON, exit 1 on timeout). A holder whose pid is dead or
whose lock is older than the 60-minute reclaim window is reported as stale; the next `merge-next`
reclaims it under that same flock. Do not build a parallel lock system: `merge-status` and
`await-merge` only observe and wait on the lock `merge-next` already uses.

## Reading state during a peer's merge

A merge stashes the exempt live dirt and resets `.goal-loop/coordinator/state.json` to the committed
copy for the trial merge, then restores the live snapshot when the merge finishes (green or red).
During that window `coordinator status --json` and `coordinator queue` can transiently omit a
lease that was just claimed or submitted, or report a lease back as `claimed` after its submit.
That is the reset copy, not lost work. **Do not re-claim:** the live record is restored when the
peer's merge completes, and a second claim creates a duplicate lease that forces other agents to
rebase. Wait for the merge lock to clear (`coordinator merge-status` reports
`mergeInProgress: false`, or `coordinator await-merge` blocks until it does; `coordinator status
--json` shows `mergeLock: null`), then re-check. The same applies to workstream headings in
`SPEC.md`: several sessions append at
once, so derive the label from your lease slug instead of guessing the next Roman numeral.

## Shared artifacts

Some files are shared by everyone: `.goal-loop/coordinator/state.json`, `docs/changelog.html`
and `.goal-loop/changelog-pending` (defaults), plus whatever the repo adds to `sharedPaths` in
`.goal-loop/coordinator/config.json` (comma-separated scopes). Shared files never fail the submit
scope check. You do not need to hand-edit `docs/changelog.html`, write a manual `behavior-change`
note, or run `spec-anchors`: merge-next auto-generates a factual `behavior-change: <slug>` entry,
ensures the per-slug SPEC anchor on the merged tree, and auto-archives the oldest per-slug blocks
to `specs/archive/workstreams.md` when SPEC.md exceeds its 2,070-line cap. Optional manual control is still available:
write your note to `.goal-loop/changelog-pending/<slug>.md` (merge-next folds it in; your note wins over
the generated one) or append your own prose to `<!-- workstream:<slug>:start/end -->`. SPEC.md
prose is append-only at per-slug anchors (`bun script/diag/spec-anchors.ts ensure <slug>` /
`append <slug> <file>`); counts are not stored there, so there is no marker to share or re-count.

If your claim genuinely spans shared files, keep the edits minimal and expect conflicts.
The preflight in merge-next names every in-flight lease whose scope your merge overlaps, and separately
blocks on shared code/test semantic risk when two leases touch different files of the same module. Refactor
the coupling or resolve the affected leases; do not use forced scope changes to walk around the block.
The one exception is ordering, not scope: a peer already submitted behind you in the FIFO queue gets a
warning, because it can no longer be edited and rebases after your merge lands.
Generic or undifferentiated groups are not semantic hard blocks; textual conflicts and docs automation still apply.

## When you are blocked

The merge pipeline never force-lands a red tree. If your lease is the loser of a conflict:

1. `git -C worktree/wt-<slug> rebase dev`
2. resolve the conflict
3. re-run the gate in your worktree (`bun run check`)
4. `coordinator merge-next` again. Your lease is still submitted; no need to re-submit

If the gate fails on the merged result, `dev` is untouched and the error prints the fix
and the exact recovery. Fix the branch, then re-run `merge-next`. If dev moved under your
lease, `coordinator merge-next --wait` rebases it and gates the merged tree for you; if a merge
ahead of you owns the FIFO head, `--wait-for-turn` queues your turn.

If a merge died mid-flight, `coordinator doctor` tells you: main-checkout state, dangling
worktree, dangling `node_modules` symlinks, spec counts at gate time, merge-lock health.
Exit code 1 means at least one check failed; the output says what and how to fix it.
`doctor --json --quick` skips only the spec-counts probe (a full test+pack run) and still
runs every structural check; it records a `spec-counts-skipped` warn. Use it for a fast
health poll, and the default when you need the count gate verified.

### Read-only command speed (measured, 700 leases)

`status --json --all` and `doctor` used to spawn `jq`/`git` once per lease. Both now read
all leases in one jq pass and only touch the filesystem for worktrees that exist. Numbers
are median ms of 3 runs from `bun script/diag/coordinator-bench.ts --leases 700 --runs 3`:

| Command | Before | After |
|---|---:|---:|
| `status --json --all` | 10691 ms | 326–368 ms |
| `doctor --json` (no spec-check in fixture) | 5526 ms | 52–67 ms |
| `status --json` (active only) | 39 ms | 31–38 ms |

`doctor --json --quick` is new: it was an unknown flag (exit 2) before, and now completes
in ~50 ms with the structural checks intact. Full `doctor --json` on the real tree went
from 57.0 s to 49.1 s — the remaining time is the spec-check probe itself, which is
intentionally unchanged and skippable via `--quick`. Run the harness with
`--coordinator <path>` to compare any two builds.

## Field gotchas (audited against the binary, 2026-11-21)

A note circulated with eight "gotchas". The table keeps what the code actually enforces and corrects
what did not hold; every verdict was checked against `packages/coordinator/bin/coordinator` (and
`script/gate/spec-check.ts` for the marker claim).

| Field note | Verdict | Working rule |
|---|---|---|
| Overlapping live lease rejects `claim` without `--force` | Accurate | Claim a broad scope up front. `claim --force` prints `warning: path overlap with <slug> (forced)` to stderr and persists the override on the new lease as `forcedOverlap`/`forcedOverlapAt`/`forcedOverlapWith` (mirroring `submit --force`, which records `forcedScope*`). Overlaps with `done` leases never block. |
| Scope is checked at `submit`, not `claim`; `--force` overrides | Accurate | Submit from the worktree; expect listed violations and a logged override. Shared paths (`state.json`, `docs/changelog.html`, config `sharedPaths`) never fail the check. |
| `submit` takes no slug argument | Accurate | It derives the slug from the current `wt/<slug>` branch; any positional arg is `unexpected argument`. |
| `merge-next` needs an explicit target from the main repo | Accurate, now discoverable | From the main repo, pass `--target <slug>` (or the bare slug); from a `wt/<slug>` worktree it defaults to your own lease. Top-level `--help` now lists `[<slug>|--target <slug>]`. |
| `dev` can move while you work | Accurate; now automated | Plain `merge-next` still fails with `merge-base(...) is not dev tip`, `dev` untouched. `merge-next --wait` instead drains the lock, auto-rebases your branch onto current dev in a throwaway worktree, then gates the merged tree (the only gate run) and lands it. A conflict prints the exact recovery. |
| Rebase conflicts cluster in `SPEC.md` / `docs/changelog.html` | Fixed at the source | SPEC.md prose is append-only at per-slug anchors (`bun script/diag/spec-anchors.ts ensure <slug>`); changelog notes go to `.goal-loop/changelog-pending/<slug>.md`, which merge-next folds in. Parallel commits touch disjoint files, and `--wait` rebase lands them. No marker to re-count. Caveat: for `src/core`/`src/runtime` changes `check:invariant` still requires a SPEC update (`SPEC.md` or a `.goal-loop/spec-pending/<slug>.md` note) and a changelog update (`docs/changelog.html` or a `.goal-loop/changelog-pending/<slug>.md` note) in the same change set; merge-next auto-generates both on the merged tree (`script/gate/docs-auto.ts` + `docs-watch.ts once`) so no hand editing is needed, though meaningful agent-authored prose is still welcome and wins. |
| `merge-next` lands the oldest submitted lease | Now enforced | Non-head leases are refused with a FIFO error; use `--wait-for-turn` to wait for your turn or `--force` to override. `queue --json` shows positions. |
| The SPEC gate reads a stored marker | Obsolete | `script/gate/spec-check.ts` computes file/test counts at gate time; nothing is stored in SPEC.md and `--write` is a no-op. |
| A submitted lease cannot be re-submitted | Accurate; conclusion was too hedged | **Do not re-submit.** After `git rebase dev` the `wt/<slug>` branch itself is rewritten, so its tip is the rebased commit and `merge-next` tracks it — no re-submit, no release/re-claim. `submit` refuses a `submitted` lease (`expected claimed`); release + re-claim only if you are abandoning that work. |

Two omissions worth remembering:

- **Drift is not "committed after submit".** A commit on the checked-out branch advances the branch tip
  too, so there is no drift. Drift requires a detached HEAD or a branch reset; `merge-next` refuses it
  (`dev` untouched) with `git reset --hard <branch>` as the discard path. The recovery no longer advises
  the impossible "re-submit".
- **The main checkout must be clean** apart from exempt `.goal-loop/coordinator/state.json` dirt before
  `merge-next`; the preflight also names overlapping in-flight leases and treats `SEMANTIC-RISK` code/test
  module neighbours as a hard block until the shared coupling is refactored or the affected leases are resolved.

## Never

- Commit `dev` or `main` directly. The only commits on `dev` are merges by the pipeline
  and its bookkeeping commits (`chore(coordinator): record <slug> lease done`).
- Touch the `github-single-channel` lease or worktree. It belongs to another pipeline.
- Force-push anything. There is no remote in this flow.
- Leave claimed-but-idle leases lying around. Claim, work, submit or `release`. Releasing an idle claim (`coordinator release <slug>`) clears it without losing a byte; a claim that still holds unsubmitted work needs `--force`.
- `git worktree remove` a linked worktree that carries uncommitted bytes.
  `coordinator merge-next` and `merge-abort` handle this safely; use them.

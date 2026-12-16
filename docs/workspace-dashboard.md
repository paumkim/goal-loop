# Workspace dashboard: every repo, live, in one terminal

`bun run dashboard` (from any checkout) opens a live terminal view of what is
going on in each repo under the workspace root. Nothing is configured by hand:
repos are auto-discovered as directories holding `.git`, up to two levels deep
under the root, so grouped layouts (`<root>/<group>/<repo>`) work as found.

## What it shows

One row per repo, attention first (conflicts/errors, then repos with an active
coordinator lease, then dirty trees, then unpushed commits, then clean):

- branch and health word (`conflict` / `dirty` / `active` / `unpushed` / `clean`)
- staged / modified / untracked / conflicted counts
- ahead/behind vs upstream (`↑2`), worktree count when a repo has more than one
- last commit age and subject
- each active coordinator lease under the repo row: slug, status, agent, activity
  note — the live roster of `coordinator peers`, across all repos at once

The header carries the totals: repos, dirty, conflicts, active leases, unpushed.

## Roots, config, and snapshots

- Default root: the parent of the current repo — running it inside
  `~/Projects/<repo>` watches every sibling repo in `~/Projects`. Outside a
  repo, the cwd itself is the root.
- `--root <dir[,dir…]>` overrides (repeatable); `--exclude <name,…>` skips
  directory names during discovery.
- `--init` writes an auto-generated config to
  `${XDG_CONFIG_HOME:-~/.config}/goal-loop/workspace-dashboard.json`
  (`roots`, `exclude`, `intervalMs`) which later runs pick up automatically.
- `--once` prints a single snapshot; `--json` prints the collected snapshot as
  JSON for scripts. Piping stdout (not a TTY) always means one snapshot.
- `--interval <2s|500ms|1m>` sets the live refresh (default 3s, minimum 500ms);
  a slow collection simply makes the next cycle start later.

## Live keys

`q` or Ctrl-C quits, `r` refreshes now, `j`/`k` scroll, `+`/`-` adjusts the
interval. The cursor is hidden and the alternate screen is used, so quitting
restores the terminal exactly as it was.

The implementation is `script/diag/workspace-dashboard.ts`; its pure parsers
and renderer are unit-tested in `test/script/workspace-dashboard.test.ts`.

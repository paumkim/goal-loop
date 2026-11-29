# Autonomy Backlog

Tasks here are picked up by `prompter tick`, one at a time, highest severity first
(P1 > P2 > P3 > unranked > P4), then in file order. Write one unchecked item per unit of
work. Add details that make "done" verifiable. Agents can file lines themselves with
`prompter propose` (dry-run by default; `--harvest` promotes open improvement-ledger items). To rank a hand-written line the same way, append `<!-- prompter-intake: key=local:<name> severity=P1 source=human -->` to it.

<!-- prompter: add, edit, or remove lines freely. Status markers are managed by prompter. -->

- [ ] Fix the remaining loop-semantics misstatement. The loop section of `docs/install.html` (~line 78) says "the evaluator proposes the next goal under a strict contract". `AGENTS.md:10` is canonical: a dedicated `loop-planner` child proposes the next condition, and the evaluator never proposes the next goal — it only judges. Rewrite that sentence to match, and add the same canonical statement to the `systemReminder` text built in `src/core/prompts/evaluator.ts` so the live evaluator prompt carries it. Update any test that snapshots the reminder. If `docs:check` complains about stamps, regenerate with `bun run docs:once` and commit the refreshed stamps. Done = `bun run check` green and one commit ahead of `dev` on the task branch. <!-- prompter: in_review id=22a3f6742073 -->

## Notes
- Re-run a failed/rejected task: run `prompter cleanup <repo>` (removes its stale branch/worktree), delete its `<!-- prompter: ... -->` marker, and leave the box unchecked.
- A task marked `in_review` is left alone until you run `prompter review` and approve or reject it.
- `prompter stop` writes the global kill switch; `prompter resume` removes it.

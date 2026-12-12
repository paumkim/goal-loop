# Efficiency audit: prompt surfaces, loop steps, tool use, simplification

**Base:** `dev` at `50831cd2` (`docs: refresh changelog and stamps on the merged tree`).
**Lease:** `efficiency-audit-simplifications` on `wt/efficiency-audit-simplifications`.
**Method:** measure the four budget gates, read every prompt surface and loop-mechanism file, scan
the source tree for duplicated helpers and prose lines, then implement only the cuts that are
behavior-preserving and test-covered. Unsafe findings are filed in
`docs/improvement-backlog.json`, never forced into this lease.

## 1. Measured baseline

| Gate | Reading | Headroom |
| --- | --- | --- |
| prompt-budget prompts | 622 / 700 lines | 78 |
| prompt-budget harness-instructions | 31 / 45 | 14 |
| prompt-budget AGENTS.md | 74 / 90 | 16 |
| prompt-budget skills | 1132 / 1200 | 68 |
| prompt-budget judge-flow | 77 / 90 | 13 |
| prompt-budget cross-surface duplicates | 0 / 0 | 0 |
| prompt-budget anti-pattern hits | 0 | 0 |
| bloat-budget sourceLines | 29640 / 29660 | **20** |
| bloat-budget trackedFiles | 707 / 720 | 13 |
| bloat-budget testFiles | 325 / 328 | 3 |
| codequality functions | 1256 / 1256 | **0** |
| codequality total cyclomatic | 5066 / 5066 | **0** |
| codequality total exits | 1986 / 1986 | **0** |
| codequality total cognitive | 5209 / 5210 | 1 |

The cap wall is the dominant finding: three codequality metrics sit exactly at their ceiling and
`sourceLines` has 20 lines. Any lease that adds code has to pay for itself in deletions, so the
highest-value efficiency work here is net-negative simplification, not new machinery.

## 2. Findings

Severity is about current cost, not aesthetics. Disposition: **fixed** (this lease), **backlog**
(filed, unsafe to force), or **keep** (deliberate, documented).

| Id | Finding | Evidence | Severity | Disposition |
| --- | --- | --- | --- | --- |
| E1 | `provesAbsence` had three implementations and four inline ENOENT/ENOTDIR casts | `core/foundation/presence.ts`, copies in `core/telemetry/learning-log.ts` / `core/evidence/dossier-index.ts`, inline checks in `agents/config.ts`, `coordinator/coordinator-wait.ts` (2), `coordinator/git.ts`, `coordinator/advancement-ledger.ts` | medium | **fixed** |
| E2 | One prompt facade hop is redundant: `core/prompts.ts` re-exports `core/prompts/index.ts`, which re-exports five topic modules | `src/core/prompts.ts:2`, `src/core/prompts/index.ts` | low | **keep** |
| E3 | The evaluator rubric repeats itself inside one prompt: the commit rule rides both `facts()` and `rubric()`, and the verifier rule rides both `RULES` and the completion condition | `agents/prompts/evaluator.ts` `facts`/`rubric`/`OUTPUT` | low | **keep** |
| E4 | Coordinator-only lease language is injected into every evaluator prompt, including direct repos with no merge queue | `COMPLETION_CONDITION` item 3 in `core/prompts/shared.ts` | low | **keep** |
| E5 | The agent-message interpretation rule (~600 chars) rides every worker request, not only requests near a message | `AGENT_MESSAGE_INTERPRETATION` injected unconditionally in `host-hooks.ts` | low | **backlog** |
| E6 | A worker request pays one inbox scan for the unread hint even when no message could exist | `messaging.count(address)` in `host-hooks.ts` `injectMessagingHints` | low | **keep** |
| E7 | The standby watcher scans two storage prefixes every 2s and the work watcher ticks every 5s | `standby.ts` `setInterval`, `work-watcher.ts` `WORK_WATCHER_TICK_MS` | low | **keep** |
| E8 | 36 inline `typeof x !== "object" \|\| x === null` guards plus three local `isRecord` variants | `grep -rn` over `src/`, `core/coordinator/wire.ts`, `goal-loop/work-model.ts`, `runtime/store.ts` | medium | **backlog** |
| E9 | `String(error)` is repeated as a dedupe signature at 8 sites | `tui/app-helpers.ts`, `tui/session-cache.ts`, `runtime/store.ts`, `runtime/messaging.ts`, `core/telemetry/file-log.ts`, `core/judging/mirror.ts`, `plugin/harness/index.ts` (2) | low | **backlog** |
| E10 | `bun run check` chains 17 gates sequentially, so one slow gate idles every core | `package.json` `check` | medium | **backlog** |
| E11 | The `work` loop is already batched: one wake per idle minute, one belt step per wake, one batched lease per theme, a repeat-pass feature rule instead of repeated hunts | `work-directive.ts` `workRecap`, `work-belt.ts` | low | **keep** |
| E12 | The tool surface is 7 goal tools, each with a live consumer; none is dead | `hooks/tools.ts` registrations | low | **keep** |

## 3. Fixed in this lease (E1)

Every ENOENT/ENOTDIR probe now imports the canonical `provesAbsence` from
`src/core/foundation/presence.ts`. The three copies collapse to one, and the four inline casts
become one call. Semantics are identical: only `ENOENT`/`ENOTDIR` prove absence, and any other
error still reaches the existing fenced `onError` path (or the tri-state `undefined`).

Measured on the worktree, before → after:

| Metric | Before | After |
| --- | ---: | ---: |
| codequality functions | 1256 | 1254 |
| codequality total cognitive | 5209 | 5203 |
| codequality total cyclomatic | 5066 | 5060 |
| codequality total exits | 1986 | 1984 |
| bloat-budget sourceLines | 29640 | 29628 |

Diff: 6 files, +10 / −22 lines. Behavior is pinned by the existing coordinator, agents, learning-log
and dossier suites (568 tests pass across `test/coordinator` and `test/agents`, plus the focused
core suites); no test needed weakening or rewriting.

## 4. Keep: why the other findings are not cuts

- **E2 prompt facade hop.** The two-hop facade is deliberate: the reorg split oversized modules
  behind facades to keep published import paths stable, and `test/core/prompt-retired-exports.test.ts`
  pins both export tables so a retired builder cannot quietly return through a star export. Collapsing
  the hop would trade 8 lines for a weaker API gate.
- **E3 rubric repetition.** Each line is incident-backed and pinned by
  `test/core/prompts.test.ts` (commit rule, bounded completion condition, verifier closure, broad
  corroboration). The repetition is belt-and-braces for a small judge, not accidental prose.
- **E4 lease language in direct prompts.** `COMPLETION_CONDITION` is one constant shared by every
  judge prompt; making item 3 policy-aware would fork the contract that the tests pin in both modes.
  A direct repo cannot satisfy a lease check, but it also cannot be misled by it: the item only
  demands that absent work is not credited.
- **E6 inbox scan.** The unread hint is the only way a worker learns mail is waiting without a wake;
  a cached count would be stale exactly when it matters. The scan is one bounded storage read.
- **E7 tick cadence.** The 2s/5s ticks are the detection latency for merge wakes and idle resets,
  and both scans are bounded (the advancement ledger reads a 256 KB tail, not the whole file). The
  host storage port offers no watch/event source, so polling is the only mechanism.
- **E11 loop cadence.** The wake is already once per fully idle minute, the belt rotates one step
  per wake, and a repeat pass owes a small feature instead of a repeated hunt. Shortening the
  cadence would multiply turns; lengthening it would delay merges.

## 5. Backlog: filed, not forced

- **E5 agent-message rule.** Making the rule conditional needs a host signal for `goal_msg_read`
  tool output (a message can enter context mid-turn without an `[Agent Message]` wake). Until then,
  unconditional injection is the only fail-safe.
- **E8 shared object guard.** One foundation `isRecord` could absorb 36 inline guards and three
  local variants, but TypeScript narrowing changes at every site and each needs its own check.
- **E9 error signature helper.** A one-line `errorSignature` would centralize the dedupe-key
  convention; it is blocked only by the function cap, which this lease relieved by two.
- **E10 parallel gates.** The read-only gates could run concurrently, but `check` also runs
  writers (`check:dist`, docs-watch reads git state) and interleaved output would make failures
  unreadable. It needs a per-gate read-only classification first.

## 6. Verification

- `bun run typecheck` (worktree) — clean.
- `bun test test/coordinator test/agents` — 568 pass, 0 fail.
- Focused core suites (dossier index, learning log, presence) — 93 pass, 0 fail.
- `bun run check` on the final tree before submit.

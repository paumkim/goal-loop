# Shadow wiring audit

> **Historical record.** This is a dated audit of an earlier build. The config fields it names — `compactOnLoopIteration`, `maxLoopSummaryTokens`, and `nextGoal*` — and the judge-driven `/loop` state machine it describes are retired. `/loop` now starts the bounded queue loop in `packages/loop` through `src/plugin/goal-loop/queue-adapter.ts`. The findings below are kept verbatim as an audit record, not as current config or behavior.

An independent read-only audit of the goal-loop plugin: every control, toggle, command, RPC method and
interactive key that is *declared* must be *connected*, and every toggle must behave both when enabled and
when disabled. The audit ran while other agents held leases on the runtime entry, prompts, messaging and
tests; their claimed paths were left untouched.

## How to reproduce

```sh
bun script/gate/wiring-audit.ts   # 38 mechanical source assertions; exit 0 = all pass
bun run check                 # typecheck + full test suite + dist/TUI/docs/invariant/spec gates
```

`script/gate/wiring-audit.ts` is the machine-checkable half of this report. It fails the moment a consumer,
an OFF branch, a command registration, an RPC handler or a keybinding disappears. The tables below are
the human-readable evidence behind those assertions. Citations name files and symbols, never line
numbers: lines drift on every edit, while the audit script is the authority for exact locations.

## 1. Configuration toggles — all 26 fields consumed

Every field of `GoalConfig` (`src/core/foundation/config.ts`) has at least one consumer outside its own module,
and every OFF/ZERO branch is reachable. Representative evidence:

| Toggle | ON path | OFF / ZERO path | Evidence |
|---|---|---|---|
| `evaluator.mode` | `session`/`independent` select the generation model for `summarize`/`nextGoal` | absent → `auto` resolves to `session` | `config.ts`, `evaluator.ts`, `index.ts` |
| `evaluator.consensus` | `2` runs a second vote, fail-closed on disagreement | `1` returns the native verdict untouched | `evaluator.ts` |
| `evaluator.verifyChecks` / `verifyTimeoutMs` | build the verification matrix, run on a `met` verdict | empty matrix → gate skipped | `controller.ts` |
| `commit.enabled` | `required: true` policy | `git.ts` → `required: false` | `config.ts`, `git.ts` |
| `systemReminder` | pushes the stable reminder into `event.system` | no push | `index.ts` |
| `update.mode` | schedules the GitHub check | `!== "auto"` → status-only fallback | `index.ts` |
| `compactOnLoopIteration` | requests a boundary compaction | `requested: false, reason: "disabled"` | `compactor.ts` |
| `learning.enabled` | resolves a journal path and writes/injects entries | `controller.ts` returns `undefined`, no file | `controller.ts` |
| `maxTurns`, `stallTurns`, `maxRetries` | cap turns / stall / retries | `> 0` guard, `0` = unlimited/disabled | `controller.ts` |
| `checkinMinutes`, `maxIdleCheckins` | schedule idle nudges | `0` disables | `controller.ts` |
| `maxLoops`, `maxLoopSummaryTokens`, `maxConditionChars` | cap loop versions, summary chars, condition length | bounded/unbounded by config | `controller.ts` |

`update.channel` is consumed only in the progress toast inside `src/`, but the check itself is effective:
`bin/goal-loop.mjs` re-reads `plugins[].options.update` from disk (`normalizePrefs`, `readPluginState`,
`readUpdatePrefs`) and both `channel` and `updates` commands persist it in that shape. `evaluator.mode`
likewise drives generation, not per-turn judgment: since the native-only-verdict change, `evaluate()`
always scores the host verdict and `mode` selects the independent/session generation model.

## 2. Commands, RPC and events

| Surface | Registered | Dispatched | Verdict |
|---|---|---|---|
| `goal` | `index.ts` | `controller.command` at `index.ts`; e2e and prompter drivers | wired |
| `goal-loop` | `index.ts` | loop branch + bare directive at `index.ts` | wired |
| `reset-context` | `index.ts` | consumed by the compaction hook at `index.ts` | wired |
| `parse` controls `status`/`clear`/`set`/`invalid` | `core/parse.ts` | `controller.ts` | wired |
| RPC `get`/`list`/`status`/`clear` | `rpc.ts`, handlers `rpc-handlers.ts` | `ctx.rpc.register` at `index.ts`; TUI/e2e/prompter clients | wired, contract and handler sets match exactly |
| events `changed`/`notice` | `rpc.ts` | emitted `index.ts`, subscribed `tui.tsx` | wired, re-subscribes with backoff |

No handler is defined without a registration, no caller names a missing method, and subscriptions are
established in TUI setup rather than merely declared.

## 3. Interactive controls

All 12 core dialog bindings (`dialog-keys.ts`) reach a real action: `p`/`x`/`m`/`t` toggle their
flag both ways, `c`/`r`/`1`-`4` copy or navigate, `up`/`down`/`pageup`/`pagedown`/`home`/`end` move the
scrollbox. The keymap factory is mounted at `tui.tsx`. HUD keys (`escape`/`up`/`down`/`enter`),
mouse affordances, dossier rows, the find row, view tabs and every palette item all resolve to a state
setter, RPC, clipboard write or router call. No stub or no-op handler was found.

Every destructive clear path funnels through `requestClearGoal` (`tui.tsx`), which uses a native
confirm and fails closed — footer, card, context menu (keyboard and mouse) and palette are all guarded.

## 4. Defect found and fixed — the mirror toggle only worked on one side

`OPENCODE_GOAL_MIRROR=0` is documented as disabling the owner-only convergence mirror, but the flag was
checked only on the server's **write** side (`src/index.ts`). The TUI's **read** side
(`src/tui.tsx`) was unconditional: with the flag off, a mirror left behind by an earlier run could
still be read on a re-pull and painted over a wedged RPC. That is both a stale-state hazard and a
half-working toggle.

Fix: `src/tui.tsx` gates `createGoalMirror()` on the same flag and `refreshFromStorage` uses
`goalMirror?.read(...)`, so the disabled state behaves exactly like a missing mirror. `dist/tui.js`
was rebuilt. The audit script pins both halves of the symmetry so the asymmetry cannot return.

## 5. Residual risk, deliberately out of scope

- Host keymap validity for `pageup`/`pagedown`/`home`/`end` cannot be checked from this repo; the footer
  prints the shorthand `pgup/pgdn` while the binds are the host-contract names. Tests pin the binds.
- `foreignMoreExpanded` and `dialogView` are not reset when the dialog closes; all states remain reachable.
- Files claimed by the concurrent agents (`src/index.ts`, `src/core/prompts.ts`,
  `src/runtime/messaging.ts`, their tests, `SPEC.md`) were audited read-only and not edited here.

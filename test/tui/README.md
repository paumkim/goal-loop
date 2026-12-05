# test/tui/
Files in `test/tui`.
| File | What it is |
| --- | --- |
| `cell-width.test.ts` | `cellWidth` is a memoized wrapper over `string-width`; its contract is to return exactly the same |
| `dialog-crash-records.test.tsx` | Regression guard for the live-session crash reported as |
| `dialog-find-keys.test.ts` | The dossier's find input owns its keystrokes. This suite drives the exact command array the host |
| `dialog-keys.test.ts` | The dialog's advertised keyboard — the `p` / `x` / `c` / `r` chords and the four scroll keys — |
| `dossier-goal-dir.test.tsx` | The dossier doors must resolve the goal's directory, not the directory the TUI process happened to |
| `intent-icons.test.ts` | Pins the live activity-icon contract: the nine nerd codepoints from the design snippet, the ASCII arm |
| `loop-chrome-absent.test.tsx` | A plain `/goal` must paint no chrome from the retired judge-driven loop: no loop rail/pips, no |
| `mirror.test.ts` | The stranded-indicator incident (2026-11-17 background service: 77 consecutive HTTP 500s on |
| `pill-timer.test.tsx` | Pins the ambient pill's time-tracking contract: |
| `render-fixtures.tsx` | Shared fixtures and render harnesses for the split `/goal` TUI suites in `test/tui/`. |
| `scrollbar.test.tsx` | Unit + headless-render tests for the dialog scrollbar chrome (`src/core/ui/scrollbar.ts` and the |
| `status-dialog-failure.test.tsx` | Focused regression for the residual UX gap in checklist iteration 5: host toasts do not render |
| `status-dialog-tab-state.test.tsx` | Regression for the history subtree's instance lifetime across status-dialog tab flips. The |
| `tui-alignment-invariants.test.tsx` | Headless alignment invariants for the /goal surfaces — the card and the pill. Mounts the real |
| `tui-context-render.test.tsx` | Render-layer proof that the context meter paints the finite post-compaction size once it is |
| `tui-error-messages.test.ts` | Regression tests for user-facing error text. The TUI used to hand raw `Error` values — and even |
| `tui-error-surface.test.ts` | Source-level regression guard for the TUI's user-facing error surfaces. A formatter unit test proves |
| `tui-find-chords.test.tsx` | Host wiring for the dossier find bar: the dialog reports its local find-open signal upward, the TUI |
| `tui-hud-accent.test.ts` | Reduced-color accent mappers for the card surfaces. |
| `tui-hud-card-render.test.tsx` | HudCard render states, the row-plan ceiling, arming, spend in the why ledger and menu selection paint. |
| `tui-hud-card-rows.test.tsx` | Card row planning: hints, spend/context/why rows, viewport ceilings, width and breathing room. |
| `tui-hud-footer.test.ts` | Footer button cells, tier thresholds, pin/copy labels and hint copy. |
| `tui-hud-menu-model.test.ts` | Context-menu row model and keyboard selection arithmetic. |
| `tui-hud-pill-model.test.ts` | Pill model, ambient breath, pin suffix/budget, motion gating and terminal acknowledgment. |
| `tui-hud-remediation.test.ts` | Failure-first remediation: failed, impossible, retry streaks and paused causes. |
| `tui-hud-stale-sessions.test.ts` | Stale live / recent-terminal / expired terminal session predicates. |
| `tui-hud-width-measure.test.tsx` | The HUD card's mount-width probe (2026-11-17): the card mounts inside the opencode v2 composer, |
| `tui-pill-card-coherence.test.tsx` | The pill and the HUD card are ONE accordion surface: the pill is the persistent stripe on the |
| `tui-refresh-order.test.ts` | A mirror file is a best-effort copy of an earlier emission. Reading it next to a slow RPC let a |
| `tui-render-card-menu.test.tsx` | HudCard right-click context menu: rows, doors and inert wiring. |
| `tui-render-card-rows.test.tsx` | HudCard context meter, why row, and the fresh-goal evaluator teaching hint. |
| `tui-render-dialog-body.test.tsx` | StatusDialogBody: overview/ledger branch selection, snapshot staleness, state words, context meter and retry watch. |
| `tui-render-dossier.test.tsx` | Dossier outline rail, verify/reach/sign/seal rows, and find-in-the-record. |
| `tui-render-elsewhere.test.tsx` | The elsewhere block for other sessions holding live goals. |
| `tui-render-footer.test.tsx` | DialogFooter at the 80-column floor and the wider label tiers. |
| `tui-render-history.test.tsx` | History block, the inline why ledger, and the verdict-trail copy control (src/tui-history.tsx). |
| `tui-render-mouse-affordances.test.tsx` | Copy affordances: mouse copy wiring, in-modal acknowledgments, hover grammar and button discipline. |
| `tui-render-view-tabs.test.tsx` | View tabs (overview/ledger) and the in-screen dossier tab. |
| `tui-snapshots.test.tsx` | Full-frame snapshot tests for the HUD's named layout states — the craft-bar requirement that |
| `verdict-history-retention.test.ts` | The verdict-trail retention cap, unit level: the bounding helper itself, the cap-aware count the |
| `verdict-intake.test.ts` | Regression test for the "stuck on checking" symptom: the evaluator returns a verdict, the backend commits |
| `wire.test.ts` | Deep-clone and break one named top-level field, so each rejection case is explicit. |
| `workflow-trail.test.tsx` | The persistent signal trail: toasts fade, but the workflow notices the host already emits must stay |
| `workflow-visibility.test.ts` | Focused tests for the workflow visibility surface: the pure model that turns already-persisted |
> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

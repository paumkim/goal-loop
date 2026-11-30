# test/tui/

Files in `test/tui`.

| File | What it is |
| --- | --- |
| `cell-width.test.ts` | `cellWidth` is a memoized wrapper over `string-width`; its contract is to return exactly the same number for every input, cached or not. |
| `dialog-crash-records.test.tsx` | Regression guard for the live-session crash reported as "goal-loop.tui crashed in dialog: undefined is not an object (evaluating 'e.length')". |
| `dialog-find-keys.test.ts` | The dossier's find input owns its keystrokes. |
| `dialog-keys.test.ts` | The dialog's advertised keyboard — the `p` / `x` / `c` / `r` chords and the four scroll keys — with the host subtracted. |
| `dossier-goal-dir.test.tsx` | The dossier doors must resolve the goal's directory, not the directory the TUI process happened to start in. |
| `intent-icons.test.ts` | Pins the live activity-icon contract: the nine nerd codepoints from the design snippet, the ASCII arm that stands in under reduced color, the… |
| `loop-chrome-absent.test.tsx` | A plain `/goal` must paint no chrome from the retired judge-driven loop: no loop rail/pips, no `◎ loop` state word, no compaction marker. |
| `mirror.test.ts` | The stranded-indicator incident (2026-11-17 background service: 77 consecutive HTTP 500s on /api/rpc/goal/get; 2026-11-18 standalone: 25+ consecutive… |
| `pill-timer.test.tsx` | Pins the ambient pill's time-tracking contract: |
| `scrollbar.test.tsx` | Unit + headless-render tests for the dialog scrollbar chrome (`src/core/ui/scrollbar.ts` and the host-owned scrollbox wiring in `src/tui.tsx`). |
| `status-dialog-failure.test.tsx` | Focused regression for the residual UX gap in checklist iteration 5: host toasts do not render above the status modal, so a throwing… |
| `status-dialog-tab-state.test.tsx` | Regression for the history subtree's instance lifetime across status-dialog tab flips. |
| `tui-alignment-invariants.test.tsx` | Headless alignment invariants for the /goal surfaces — the card and the pill. |
| `tui-context-render.test.tsx` | Render-layer proof that the context meter paints the finite post-compaction size once it is re-derived, and that a `changed` snapshot without a… |
| `tui-error-messages.test.ts` | Regression tests for user-facing error text. |
| `tui-error-surface.test.ts` | Source-level regression guard for the TUI's user-facing error surfaces. |
| `tui-find-chords.test.tsx` | Host wiring for the dossier find bar: the dialog reports its local find-open signal upward, the TUI feeds that signal to the keymap factory, and… |
| `tui-hud-width-measure.test.tsx` | The HUD card's mount-width probe (2026-11-17): the card mounts inside the opencode v2 composer, which sits beside the sidebar — not at the terminal's… |
| `tui-hud.test.tsx` | Headless tests for the HUD: pure model helpers in src/core/ui/hud.ts (pill label/tone, failure-first-class remediation) and the compact card in… |
| `tui-pill-card-coherence.test.tsx` | The pill and the HUD card are ONE accordion surface: the pill is the persistent stripe on the host's jump-to-latest row (the panel's bottom seam… |
| `tui-refresh-order.test.ts` | A mirror file is a best-effort copy of an earlier emission. |
| `tui-render.test.tsx` | Headless render tests for the `/goal` detail-dialog components (`src/status-dialog.tsx`) and the history sections (`src/tui-history.tsx`). |
| `tui-snapshots.test.tsx` | Full-frame snapshot tests for the HUD's named layout states — the craft-bar requirement that every layout state (empty/armed, waiting-on-evaluator,… |
| `verdict-history-retention.test.ts` | The verdict-trail retention cap, unit level: the bounding helper itself, the cap-aware count the displays use, and the honest surfaces (dossier, HUD… |
| `verdict-intake.test.ts` | Regression test for the "stuck on checking" symptom: the evaluator returns a verdict, the backend commits and emits `changed` with the flag flipped,… |
| `wire.test.ts` | — |
| `workflow-trail.test.tsx` | The persistent signal trail: toasts fade, but the workflow notices the host already emits must stay recallable in the /goal dialog. |
| `workflow-visibility.test.ts` | Focused tests for the workflow visibility surface: the pure model that turns already-persisted snapshot fields into visible… |

| Folder | What lives there |
| --- | --- |
| `__snapshots__/` | See `__snapshots__/README.md`. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

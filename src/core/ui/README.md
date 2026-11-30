# src/core/ui/

Formatting, sanitising, scrollbar, HUD model, dialog keys, find, re-pull, RPC pump, opencode CLI text.

| File | What it is |
| --- | --- |
| `dialog-keys.ts` | The status dialog's keyboard commands, as a pure factory — so the advertised keymap (the footer's `up/down`, `pgup/pgdn`, `home/end`, and the `p` /… |
| `find.ts` | Find-in-record, pure: the dossier tab's live spotlight. |
| `format.ts` | Bounded-memo ceiling for the pure text folds below: long sessions must not grow caches without limit; an evicted entry simply recomputes. |
| `hud.ts` | Re-export facade for the HUD model. |
| `opencode-cli.ts` | Goals about the opencode v2 CLI itself. |
| `repull.ts` | The stale-chrome guard's re-pull, extracted pure: the TUI tick re-fetches sessions whose cached snapshot still reads live but has not been proven… |
| `rpc-pump.ts` | Reconnecting pump for the TUI's RPC event subscriptions. |
| `sanitize.ts` | Deterministic filter for model-emitted reasoning control tags. |
| `scrollbar.ts` | Pure chrome decision behind the status dialog's scrollbar: one place that decides the track and thumb tones opentui's ScrollBarRenderable paints… |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

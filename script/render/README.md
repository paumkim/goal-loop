# script/render/

Preview renders.

| File | What it is |
| --- | --- |
| `positive-finite.ts` | — |
| `render-card.tsx` | Headless render of the compact HUD card — the ambient "jump row" surface. |
| `render-dialog.tsx` | Headless render of the full `/goal` detail dialog (clamped column + host-chrome layout + scrollbox + StatusDialogBody). |
| `render-fixtures.ts` | Shared fixtures for the headless render scripts. |
| `render-history.tsx` | Headless render check for the goal-history component (`src/tui-history.tsx`). |
| `render-pill.tsx` | Headless render of the ambient goal pill — the "it's alive and working, don't worry" indicator. |
| `render-slot.tsx` | Headless render of the `session.composer.top` mount — the pill and the card through ONE slot, the way src/tui.tsx wires them — to prove the two… |
| `render-theme.ts` | Shared color palette for the headless render scripts. |
| `width-flag.ts` | The one `--width=<n>` reader for the standalone render scripts. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

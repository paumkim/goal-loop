# src/tui/

Terminal UI: the app, dialogs, history and HUD card.

| File | What it is |
| --- | --- |
| `actions.ts` | Dossier/receipt actions shared by the status dialog and the palette. |
| `affordance.tsx` | The always-mounted click-affordance cell — the hover-stability grammar shared by the three zoom levels (ambient surfaces paint their own copies of… |
| `app.tsx` | Terminal UI for goal-loop: a compact goal indicator painted on the left side of the host's jump-to-latest row (directly above the input prompt,… |
| `constants.ts` | Shared TUI timing constants. |
| `error.ts` | Plain-language error text for user-visible surfaces (toasts and the `/goal` dialog fallback). |
| `keymap.ts` | Global palette/keymap commands for the goal UI. |

| Folder | What lives there |
| --- | --- |
| `dialog/` | See `dialog/README.md`. |
| `history/` | See `history/README.md`. |
| `hud/` | See `hud/README.md`. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

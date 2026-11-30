# src/

Application source. One folder per concern; a file's folder tells you its job before you open it.

| File | What it is |
| --- | --- |
| `harness.ts` | Thin facade for the harness; implementation lives in src/plugin/harness/index.ts. |
| `hud-card.tsx` | Facade for the HUD card; implementation lives in src/tui/hud/card.tsx. |
| `index.ts` | goal-loop plugin resolution facade. |
| `status-dialog.tsx` | Facade for the status dialog; implementation lives in src/tui/dialog/status.tsx. |
| `tui-history.tsx` | Facade for TUI history; implementation lives in src/tui/history/index.tsx. |
| `tui.tsx` | Facade for the TUI plugin. |

| Folder | What lives there |
| --- | --- |
| `core/` | See `core/README.md`. |
| `plugin/` | See `plugin/README.md`. |
| `prompter/` | See `prompter/README.md`. |
| `runtime/` | See `runtime/README.md`. |
| `tui/` | See `tui/README.md`. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.

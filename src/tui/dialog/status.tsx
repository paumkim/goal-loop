/**
 * The `/goal` detail dialog body, extracted so it renders headlessly (script/render/render-dialog.tsx) and stays
 * verifiable without a live TUI. The host owns all chrome (dialog frame, backdrop, Esc) — this is just the
 * content: state line, wrapped condition/evaluator/spend rows, and the history sections. Everything is
 * presentational, rendered from the live snapshot passed in by the caller; theme tokens only.
 *
 * The implementation is split under `src/tui/dialog/status/`: `body.tsx` (the component), `helpers.ts` (pure
 * ack/foreign helpers), and one module per render concern (fix row, view strip, elsewhere, dossier row, find
 * bar, outline rail). This path stays the public surface so existing imports keep working unchanged.
 */
export { StatusDialogBody } from "./status/body.tsx"
export { FOREIGN_ROWS_VISIBLE, FAILURE_ACK, SWEEP_FAILURE_ACK, rowAck, foreignLiveRows } from "./status/helpers.ts"

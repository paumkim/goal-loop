/**
 * goal-loop plugin resolution facade. Implementation lives under ./plugin/.
 * Source-level error-surface pin (test/index-error-surface.test.ts): the moved
 * implementation is in ./plugin/commands.ts, which still uses `from "./tui-error.ts"`
 * and `Could not check for updates. ${userFacingError(error)}`.
 */
export { COLD_REPLAY, RECAP_MAX_LINES, RECAP_MAX_CHARS, createVerifier, planScopeFor } from "./plugin/index.ts"

export { default } from "./plugin/index.ts"

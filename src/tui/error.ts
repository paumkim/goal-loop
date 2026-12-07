/**
 * Facade kept so existing `src/tui/error.ts` imports keep working. The
 * implementation lives in `src/core/errors/user-facing.ts`: the server's bare
 * `/loop` handler renders the same safe error text, and core sits below both
 * plugin and tui, so neither side imports the other's surface for it.
 */
export { userFacingError, USER_ERROR_MAX_LENGTH } from "../core/errors/user-facing.ts"

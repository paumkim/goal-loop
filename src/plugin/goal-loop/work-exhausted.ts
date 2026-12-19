/**
 * Re-export shim (no logic here): the exhausted-report predicate moved to the maintain flow
 * package (`./flows/maintain/done.ts`) behind the `WorkFlow` socket. Kept so existing import
 * paths resolve unchanged; new chassis code consumes the plug hook instead.
 */
export { exhaustedWakeDue, isExhaustedWorkReport } from "./flows/maintain/done.ts"

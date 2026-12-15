/**
 * Parser facade. The `work` trigger parser lives in `./parse/work.ts`; the shared boolean
 * classifier lives in `./parse/bool.ts`. Re-exported by name so callers keep one import path.
 */
export { parseWorkTrigger, type WorkTrigger } from "./parse/work.ts"
export { parseBool } from "./parse/bool.ts"

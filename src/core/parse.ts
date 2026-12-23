/**
 * Parser facade. The `work` trigger parser lives in `./parse/work.ts`; the shared boolean
 * classifier lives in `./parse/bool.ts`; the sponsored-block stripper lives in
 * `./parse/sponsored-block.ts`. Re-exported by name so callers keep one import path.
 */
export { parseWorkTrigger, type WorkTrigger } from "./parse/work.ts"
export { parseBool } from "./parse/bool.ts"
export { mayContainSponsoredBlock, stripSponsoredBlock } from "./parse/sponsored-block.ts"

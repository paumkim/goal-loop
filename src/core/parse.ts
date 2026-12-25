/**
 * Parser facade. The `work` trigger parser lives in `./parse/work.ts`; the `@tab` directive
 * parser lives in `./parse/tab-directive.ts`; the shared boolean classifier lives in
 * `./parse/bool.ts`; the sponsored-block stripper lives in `./parse/sponsored-block.ts` and the
 * hardened payload filter in `./parse/sponsored-payload.ts`. Re-exported by name so callers keep
 * one import path.
 */
export { parseWorkTrigger, type WorkTrigger } from "./parse/work.ts"
export { deriveTabTitle, parseTabDirective, TAB_TITLE_MAX_CHARS, type TabPrompt } from "./parse/tab-directive.ts"
export { parseBool } from "./parse/bool.ts"
export { mayContainSponsoredBlock, stripSponsoredBlock } from "./parse/sponsored-block.ts"
export { containsSponsoredPayload, stripSponsoredPayload } from "./parse/sponsored-payload.ts"

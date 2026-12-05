/**
 * Parser facade. Command-specific parsers live in `./parse/goal.ts` and `./parse/loop.ts`;
 * the `work` trigger parser lives in `./parse/work.ts`; the shared boolean classifier lives
 * in `./parse/bool.ts`. Re-exported by name here so existing callers
 * keep one import path while a change to either command's parser stays in that command's file.
 */
export { CLEAR_ALIASES, parseGoalCommand } from "./parse/goal.ts"
export { parseGoalLoopDirective } from "./parse/loop.ts"
export { CARE_PROMPT, parseWorkTrigger, type WorkTrigger } from "./parse/work.ts"
export { parseBool } from "./parse/bool.ts"

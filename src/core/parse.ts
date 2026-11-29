/**
 * Parser facade. Command-specific parsers live in `./parse/goal.ts` and `./parse/loop.ts`;
 * the shared boolean classifier lives in `./parse/bool.ts`. Re-exported by name here so existing callers
 * keep one import path while a change to either command's parser stays in that command's file.
 */
export { CLEAR_ALIASES, parseGoalCommand } from "./parse/goal.ts"
export type { GoalCommand } from "./parse/goal.ts"
export { parseGoalLoopDirective } from "./parse/loop.ts"
export type { GoalLoopDirective } from "./parse/loop.ts"
export { parseBool } from "./parse/bool.ts"

/**
 * Facade for the harness. The implementation lives in
 * `src/plugin/harness/index.ts`; all existing imports stay at this path.
 */
export { evaluatorChildBySession, plannerChildByEvaluator, createHarness } from "./plugin/harness/index.ts"
export type { ArmInput } from "./plugin/harness/index.ts"

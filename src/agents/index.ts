/**
 * Public surface for the agent group.
 *
 * Everything about goal-loop's agents lives here: identity and prompts (`./evaluator.ts`,
 * `./planner.ts`, `./prompts/`), host agent registration (`./registry.ts`), the host-config reader
 * (`./config.ts`) and the opt-in foreground wrappers (`./foreground.ts`).
 *
 * The only entry point is `registerAgents(ctx)`, called from `src/plugin/setup.ts`. It registers the
 * evaluator and planner agent types and then applies the foreground wrappers the user's host config
 * opts into. Nothing else needs a new setup call.
 */
import type { Plugin } from "@opencode/plugin"
import { registerAgentTransform } from "./registry.ts"
import { registerForeground } from "./foreground.ts"
export async function registerAgents(ctx: Plugin.Context): Promise<void> {
  await registerAgentTransform(ctx)
  await registerForeground(ctx)
}
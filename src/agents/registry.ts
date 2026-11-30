/** Agent registration for the server plugin: one visible agent, the Evaluator, which plans and judges. */
import type { Plugin, Agent } from "@opencode/plugin"
import { EVALUATOR_AGENT_ID, EVALUATOR_SYSTEM_PROMPT } from "./evaluator.ts"

/** The host brands display names; the name below is a fixed plugin literal, not user input. */
const asAgentName = (name: string) => name as Agent.Info["name"]

export async function registerAgentTransform(ctx: Plugin.Context): Promise<void> {
  // Ship one first-class agent type: the Evaluator. It plans the armed condition and judges every turn.
  // `AgentEditor.update` creates the agent when absent (host agent.ts contract), so registering here is
  // idempotent across reloads. `mode: "subagent"` keeps it out of the primary picker; deny-all makes tools
  // impossible even before the generate hook strips them. The visible title and system prompt are what make
  // a verdict look like a real delegated task in the terminal. Arm-time planning runs on this same child with
  // its own contract in the request text, so no second, hidden agent is registered.
  await ctx.agent.transform((editor) => {
    editor.update(EVALUATOR_AGENT_ID, (agent) => {
      agent.name = asAgentName("Evaluator")
      agent.description = "Plans the armed /goal condition and judges whether it holds from visible evidence; replies with one verdict object."
      agent.mode = "subagent"
      agent.hidden = false
      agent.color = "#A78BFA"
      agent.system = EVALUATOR_SYSTEM_PROMPT
      agent.permissions = [{ action: "*", resource: "*", effect: "deny" }] as typeof agent.permissions
    })
  })
}

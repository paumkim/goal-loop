/** Agent registration for the server plugin: the evaluator, the arm-time planner and the loop planner. */
import type { Plugin, Agent } from "@opencode/plugin"
import { EVALUATOR_AGENT_ID, EVALUATOR_SYSTEM_PROMPT } from "../core/evaluator-agent.ts"
import { PLANNER_AGENT_ID, PLANNER_AGENT_TITLE, PLANNER_SYSTEM_PROMPT } from "../core/planner.ts"
import {
  LOOP_PLANNER_AGENT_ID,
  LOOP_PLANNER_AGENT_TITLE,
  LOOP_PLANNER_SYSTEM_PROMPT,
} from "../core/prompts/planner.ts"

/** The host brands display names; both names below are fixed plugin literals, not user input. */
const asAgentName = (name: string) => name as Agent.Info["name"]

export async function registerAgents(ctx: Plugin.Context): Promise<void> {
  // Ship the evaluator as a first-class agent type, not just a rubric sent to `general`. `AgentEditor.update`
  // creates the agent when absent (host agent.ts contract), so registering here is idempotent across reloads.
  // `mode: "subagent"` keeps it out of the primary picker; deny-all makes tools impossible even before the
  // generate hook strips them. The visible title and system prompt are what make a verdict look like a real
  // delegated task in the terminal.
  await ctx.agent.transform((editor) => {
    editor.update(EVALUATOR_AGENT_ID, (agent) => {
      agent.name = asAgentName("Evaluator")
      agent.description = "Judges whether the armed /goal condition holds from visible evidence; replies with one verdict object."
      agent.mode = "subagent"
      agent.hidden = false
      agent.color = "#A78BFA"
      agent.system = EVALUATOR_SYSTEM_PROMPT
      agent.permissions = [{ action: "*", resource: "*", effect: "deny" }] as typeof agent.permissions
    })
    // Arm-time planner: one short child that turns a raw pasted /goal body into a concise, self-contained
    // condition. Deny-all and hidden — it never shows in the primary picker and needs no tools.
    editor.update(PLANNER_AGENT_ID, (agent) => {
      agent.name = asAgentName(PLANNER_AGENT_TITLE)
      agent.description = "Distills a raw /goal request into one concise condition before the goal is armed."
      agent.mode = "subagent"
      agent.hidden = true
      agent.system = PLANNER_SYSTEM_PROMPT
      agent.permissions = [{ action: "*", resource: "*", effect: "deny" }] as typeof agent.permissions
    })
    // Loop planner: a separate identity with the loop's one-line output contract. Reusing the arm-time
    // distiller here made a compliant child restate the objective with a SCOPE tag, which the repeat guard
    // rejected in favour of a delivery restatement instead of a real plan.
    editor.update(LOOP_PLANNER_AGENT_ID, (agent) => {
      agent.name = asAgentName(LOOP_PLANNER_AGENT_TITLE)
      agent.description = "Plans the next concrete, verifiable iteration of an armed /goal-loop."
      agent.mode = "subagent"
      agent.hidden = true
      agent.system = LOOP_PLANNER_SYSTEM_PROMPT
      agent.permissions = [{ action: "*", resource: "*", effect: "deny" }] as typeof agent.permissions
    })
  })
}

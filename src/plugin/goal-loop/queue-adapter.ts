/** Bridge from the plugin's `/loop` command to the queue-driven loop package.
 *
 * This is the only place the plugin reaches `packages/loop`. The queue engine owns the loop contract
 * (bounded completion, durable queue, planner-fed goals); the plugin only supplies the worker session
 * and the initial objective. Keeping the bridge injectable lets command tests avoid spawning the host CLI.
 */
import { initConfig } from "../../../packages/loop/src/config.ts"
import { Engine, type Decision, type OpenCode } from "../../../packages/loop/src/engine.ts"
import { LiveOpenCode } from "../../../packages/loop/src/opencode.ts"

export interface QueueStartInput {
  readonly sessionID: string
  readonly objective: string
  readonly cwd?: string
  readonly maxLoops?: number
  readonly api?: OpenCode
}

export interface QueueStartResult {
  readonly id: string
  readonly decision: Decision
}

export function startQueueLoop(input: QueueStartInput): QueueStartResult {
  const cfg = initConfig({
    parent: input.sessionID,
    cwd: input.cwd ?? process.cwd(),
    maxLoops: input.maxLoops,
  })
  const engine = new Engine(cfg, input.api ?? new LiveOpenCode())
  return engine.start(input.objective)
}

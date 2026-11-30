# src/agents — everything about goal-loop's agents

| File | What it is |
| --- | --- |
| `index.ts` | Public surface. The one entry point, `registerAgents(ctx)`: registers the agent types, then applies the opt-in foreground wrappers. |
| `registry.ts` | `ctx.agent.transform` registration of the one `evaluator` agent type (id, title, description, mode, permissions, system prompt). It plans and judges; no planner agent is registered. |
| `evaluator.ts` | Evaluator agent id/title and `EVALUATOR_SYSTEM_PROMPT`, plus the verdict-report parsing helpers (`verdictFromNativeReport`, `echoedCondition`, `echoMatches`, report predicates). |
| `planner.ts` | Arm-time planner role: `PLAN_COMPLETION_KIND` (a completion kind, not an agent id), `PLANNER_SYSTEM_PROMPT`, and plan parsing/distillation helpers. |
| `prompts/evaluator.ts` | The evaluator's rubric, per-verdict request builders and `<goal-evaluation>` stripping. |
| `prompts/planner.ts` | The loop steering prompts: directive, continuation, retry, check-in, strategy escalation, coordinator flow. |
| `config.ts` | Reads the user's host config (`subagent.background`, `shell.background` and the `experimental.*_background` aliases). Unset or `true` keeps stock behavior; only an explicit `false` opts in. |
| `foreground.ts` | The opt-in foreground wrappers: `subagent`/`task` waits for the child and returns its text; `shell`/`bash` forces `background: false` and a 24-hour timeout. |

Old paths (`src/plugin/agents.ts`, `src/core/judging/evaluator-agent.ts`,
`src/core/judging/planner.ts`, `src/core/prompts/evaluator.ts`, `src/core/prompts/planner.ts`)
are thin named re-export facades, kept so existing imports and tests keep working.
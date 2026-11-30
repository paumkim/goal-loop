import path from "node:path"
import type { Config } from "./types.ts"

/** Bundled prompt library: resolves from this source file to <package-root>/prompts. */
const DEFAULT_PROMPT_LIBRARY = path.resolve(import.meta.dir, "..", "..", "prompts")

export const DEFAULT_CONFIG: Config = {
  backlog: "AUTONOMY.md",
  configFile: ".prompter/config.json",
  baseBranch: "dev",
  branchPrefix: "autonomy/",
  promptLibrary: DEFAULT_PROMPT_LIBRARY,
  prompts: ["maintenance/autonomous-maintainer.md"],
  plugin: "",
  maxTasksPerTick: 1,
  maxSpendUsd: 2,
  maxTokens: 500_000,
  maxWallMsPerTick: 30 * 60_000,
  maxWallMsPerTask: 20 * 60_000,
  pollMs: 5_000,
  verifyCommand: "",
  stopFiles: [],
  allowedRepos: [],
  requireCleanTree: true,
}

/** Terminal goal statuses from goal-loop (src/core/foundation/types.ts). */
export const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["achieved", "impossible", "cleared", "failed"])
export const SUCCESS_STATUS = "achieved"

export const BACKLOG_TEMPLATE = `# Autonomy Backlog

Tasks here are picked up by \`prompter tick\`, one at a time, highest severity first
(P1 > P2 > P3 > unranked > P4), then in file order. Write one unchecked item per unit of
work. Add details that make "done" verifiable. Agents can file lines themselves with
\`prompter propose\` (dry-run by default; \`--harvest\` promotes open improvement-ledger items). To rank a hand-written line the same way, append \`<!-- prompter-intake: key=local:<name> severity=P1 source=human -->\` to it.

<!-- prompter: add, edit, or remove lines freely. Status markers are managed by prompter. -->

- [ ] Example: add a regression test for the parser and prove it with \`bun test\`

## Notes
- Re-run a failed/rejected task: run \`prompter cleanup <repo>\` (removes its stale branch/worktree), delete its \`<!-- prompter: ... -->\` marker, and leave the box unchecked.
- A task marked \`in_review\` is left alone until you run \`prompter review\` and approve or reject it.
- \`prompter stop\` writes the global kill switch; \`prompter resume\` removes it.
`

export const CONFIG_TEMPLATE = {
  backlog: "AUTONOMY.md",
  baseBranch: "dev",
  branchPrefix: "autonomy/",
  promptLibrary: DEFAULT_PROMPT_LIBRARY,
  prompts: ["maintenance/autonomous-maintainer.md"],
  model: "",
  maxTasksPerTick: 1,
  maxSpendUsd: 2,
  maxTokens: 500000,
  maxWallMsPerTick: 1800000,
  maxWallMsPerTask: 1200000,
  pollMs: 5000,
  verifyCommand: "",
  requireCleanTree: true,
}

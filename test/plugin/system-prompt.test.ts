import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { EVALUATOR_AGENT_ID, EVALUATOR_SYSTEM_PROMPT } from "../../src/core/judging/evaluator-agent.ts"
import { AGENT_MESSAGE_INTERPRETATION } from "../../src/core/prompts.ts"
import { repository, coordinatorRepository, context, cleanupRepositories } from "./helpers"
/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
afterAll(cleanupRepositories)

describe("the judge child's system prefix (CXXXVIII, opencode free gate)", () => {
  const systemParts = () => [
    { type: "text", text: "Project rules from AGENTS.md: dogfood, dev branch, merge to main." },
    { type: "text", text: "# Your Model\n- Name: Hy4 flash Free\n- Provider ID: opencode\n- Model ID: hy4-flash-free" },
    { type: "text", text: EVALUATOR_SYSTEM_PROMPT },
    { type: "text", text: "SPEC.md: another goal about a TUI footer fix." },
  ]

  test("evaluator children keep only their identity on third-party providers", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_judge", agent: EVALUATOR_AGENT_ID, model: { providerID: "9router-go", id: "KiloCode-Free" }, system: systemParts(), messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.system).toHaveLength(1)
      expect((event.system[0] as any).text).toContain("You are the Evaluator")
      expect(JSON.stringify(event.system)).not.toContain("dogfood")
      expect(JSON.stringify(event.system)).not.toContain("TUI footer")
    } finally {
      await dispose?.()
    }
  })

  test("evaluator children keep the original prefix when no entry carries the identity marker", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const original = [
        { type: "text", text: "Project rules from AGENTS.md: dogfood, dev branch, merge to main." },
        { type: "text", text: "# Your Model\n- Name: Hy4 flash Free" },
      ]
      const event = { sessionID: "ses_judge", agent: EVALUATOR_AGENT_ID, model: { providerID: "9router-go", id: "KiloCode-Free" }, system: original.map((part) => ({ ...part })), messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      // Fail open: an unrecognized host shape keeps its system prompt instead of being emptied.
      expect(event.system).toEqual(original)
    } finally {
      await dispose?.()
    }
  })

  test("evaluator children keep the full host prefix on the opencode provider (free-tier gate)", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_judge", agent: EVALUATOR_AGENT_ID, model: { providerID: "opencode", id: "hy4-flash-free" }, system: systemParts(), messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      // A trimmed judge on opencode/hy4-flash-free was rejected in ~6ms with provider.free-limit 429.
      expect(event.system).toHaveLength(4)
      expect(JSON.stringify(event.system)).toContain("You are the Evaluator")
      expect(JSON.stringify(event.system)).toContain("# Your Model")
      expect(JSON.stringify(event.system)).toContain("dogfood")
      expect(JSON.stringify(event.system)).toContain("TUI footer")
    } finally {
      await dispose?.()
    }
  })

  test("worker sessions keep their project rules untouched", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_worker", agent: "build", model: {}, system: systemParts(), messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      // 4 host parts + the standing coordinator claim rule + the agent-message interpretation rule.
      expect(event.system).toHaveLength(6)
      expect(JSON.stringify(event.system)).toContain("dogfood")
      expect(JSON.stringify(event.system)).toContain("Before editing: claim first")
      expect((event.system[5] as any).text).toBe(AGENT_MESSAGE_INTERPRETATION)
    } finally {
      await dispose?.()
    }
  })
})

describe("the standing coordinator activation rule", () => {
  test("a worker in a coordinator repo gets the claim-before-edit flow with no goal and the reminder off", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory) // no /goal armed, systemReminder defaults off
    const dispose = await (plugin as any).setup(ctx)
    try {
      const activate = async (sessionID: string) => {
        const event = { sessionID, agent: "build", model: {}, system: [] as any[], messages: [], tools: {}, options: {} }
        await hooks.context!(event)
        return event.system.map((part: any) => part.text).join("\n")
      }
      const first = await activate("ses_w1")
      expect(first).toContain("Coordinator repo. Before editing: claim first")
      expect(first).toContain("coordinator claim <goal-slug>")
      expect(first).toContain("work only there")
      expect(first).toContain("submit")
      expect(first).toContain("Never commit to dev/main directly.")
      // Not a one-shot: the same standing rule rides every later activation of the worker.
      expect(await activate("ses_w1")).toBe(first)
    } finally {
      await dispose?.()
    }
  })

  test("the harness child never receives the standing worker rule", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      for (const agent of [EVALUATOR_AGENT_ID]) {
        const event = {
          sessionID: `ses_${agent}`,
          agent,
          model: { providerID: "opencode", id: "hy4-flash-free" },
          system: [] as any[],
          messages: [],
          tools: {},
          options: {},
        }
        await hooks.context!(event)
        expect(JSON.stringify(event.system)).not.toContain("Before editing: claim first")
      }
    } finally {
      await dispose?.()
    }
  })

  test("a directory with no git repository gets no lease rule", async () => {
    const directory = mkdtempSync(join(tmpdir(), "goal-nogit-"))
    scratchDirs.push(directory)
    // The workspace generator now creates a repository by default: this case is the
    // explicit opt-out that keeps the runtime-only startup.
    const previous = process.env.GOAL_LOOP_NO_GIT_INIT
    process.env.GOAL_LOOP_NO_GIT_INIT = "1"
    try {
      const { ctx, hooks } = context(directory)
      const dispose = await (plugin as any).setup(ctx)
      try {
        const event = { sessionID: "ses_w", agent: "build", model: {}, system: [] as any[], messages: [], tools: {}, options: {} }
        await hooks.context!(event)
        // No lease rule outside a coordinator repo, but the interpretation rule still rides every worker.
        expect(event.system).toHaveLength(1)
        expect((event.system[0] as any).text).toBe(AGENT_MESSAGE_INTERPRETATION)
      } finally {
        await dispose?.()
      }
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_NO_GIT_INIT
      else process.env.GOAL_LOOP_NO_GIT_INIT = previous
    }
  })
})

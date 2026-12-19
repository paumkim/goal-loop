import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerWorkspaceTool } from "../../src/plugin/hooks/workspace-tool.ts"
import { TEMPLATE_KEEPER_FILE, WORKSPACE_TEMPLATE_REL } from "../../src/core/foundation/workspace-template.ts"

/** Scratch dirs this file created, removed when the file ends. */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-workspace-tool-"))
  scratchDirs.push(dir)
  return dir
}

const toolContext = { sessionID: "ses_agent", agent: "goal-loop", messageID: "msg", id: "call", signal: new AbortController().signal, progress: async () => {} }

/** Register the workspace tool against a fake host and run `fn` with it. */
async function withTool(
  root: string,
  fn: (tool: any) => Promise<void>,
  options: { readonly probe?: boolean; readonly directoryFor?: (sessionID: string) => Promise<string | undefined>; readonly warn?: (message: string, fields?: Record<string, unknown>) => void } = {},
): Promise<void> {
  const tools: any[] = []
  await registerWorkspaceTool({
    ctx: {
      location: { directory: root },
      tool: { transform: async (register: (editor: any) => void) => register({ add: (tool: any) => tools.push(tool) }) },
    } as any,
    log: { warn: options.warn ?? (() => {}), info: () => {}, error: () => {}, debug: () => {} } as any,
    probe: options.probe ?? false,
    directoryFor: options.directoryFor ?? (async () => root),
  })
  const tool = tools.find((candidate) => candidate.name === "workspace")
  expect(tool).toBeDefined()
  await fn(tool)
}

describe("workspace tool", () => {
  test("status is read-only: reports the plan and writes nothing", async () => {
    const root = scratch()
    mkdirSync(join(root, "app"), { recursive: true })
    mkdirSync(join(root, "assets"), { recursive: true })
    await withTool(root, async (tool) => {
      const result = await tool.execute({}, toolContext)
      expect(result.content).toContain("missing from blueprint (2): app, assets")
      expect(result.content).toContain("completeness: 0/4 buckets complete")
      expect(existsSync(join(root, WORKSPACE_TEMPLATE_REL))).toBe(false)
    })
  })

  test("capture records every missing top-level area", async () => {
    const root = scratch()
    mkdirSync(join(root, "app"), { recursive: true })
    mkdirSync(join(root, "content"), { recursive: true })
    await withTool(root, async (tool) => {
      const result = await tool.execute({ action: "capture" }, toolContext)
      expect(result.content).toContain("recorded (2): app, content")
      expect(existsSync(join(root, WORKSPACE_TEMPLATE_REL, "app", TEMPLATE_KEEPER_FILE))).toBe(true)
      expect(existsSync(join(root, WORKSPACE_TEMPLATE_REL, "content", TEMPLATE_KEEPER_FILE))).toBe(true)
    })
  })

  test("add records exactly the named paths and creates them", async () => {
    const root = scratch()
    await withTool(root, async (tool) => {
      const result = await tool.execute({ action: "add", paths: ["assets/sprites", "app/components"] }, toolContext)
      expect(result.content).toContain("recorded (2): assets/sprites, app/components")
      expect(existsSync(join(root, "assets/sprites"))).toBe(true)
      expect(existsSync(join(root, "app/components"))).toBe(true)
    })
  })

  test("add refuses a symlinked path outside the project", async () => {
    const root = scratch()
    const outside = scratch()
    symlinkSync(outside, join(root, "linked"))
    await withTool(root, async (tool) => {
      const toolResult = await tool.execute({ action: "add", paths: ["linked/nested"] }, toolContext)
      expect(toolResult.content).toContain("escapes the project root")
      expect(existsSync(join(outside, "nested"))).toBe(false)
      expect(existsSync(join(root, WORKSPACE_TEMPLATE_REL, "linked", TEMPLATE_KEEPER_FILE))).toBe(false)
    })
  })

  test("add without usable paths is refused before any write", async () => {
    const root = scratch()
    await withTool(root, async (tool) => {
      for (const input of [{ action: "add" }, { action: "add", paths: [] }, { action: "add", paths: [42] }]) {
        const result = await tool.execute(input, toolContext)
        expect(result.content).toContain("needs `paths`")
      }
      expect(existsSync(join(root, "assets"))).toBe(false)
    })
  })

  test("an unknown action is refused", async () => {
    const root = scratch()
    await withTool(root, async (tool) => {
      const result = await tool.execute({ action: "delete-everything" }, toolContext)
      expect(result.content).toContain("unknown action")
    })
  })

  test("probe mode refuses to write the blueprint", async () => {
    const root = scratch()
    mkdirSync(join(root, "app"), { recursive: true })
    await withTool(
      root,
      async (tool) => {
        const result = await tool.execute({ action: "capture" }, toolContext)
        expect(result.content).toContain("probe mode is read-only")
        expect(existsSync(join(root, WORKSPACE_TEMPLATE_REL))).toBe(false)
      },
      { probe: true },
    )
  })

  test("a caller-directory read failure falls back to the instance directory and warns", async () => {
    const root = scratch()
    mkdirSync(join(root, "app"), { recursive: true })
    const warnings: string[] = []
    await withTool(
      root,
      async (tool) => {
        const result = await tool.execute({}, toolContext)
        expect(result.content).toContain("missing from blueprint (1): app")
      },
      { directoryFor: async () => { throw new Error("session gone") }, warn: (message) => warnings.push(message) },
    )
    expect(warnings).toContain("workspace directory read failed; using instance directory")
  })
})

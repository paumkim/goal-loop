/** A judge that cannot reply must not leave the asking session believing it was notified of a reply. */
import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { evaluatorChildBySession } from "../../src/harness.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-msg-truth-"))
  scratchDirs.push(dir)
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  return dir
}

function context(directory: string) {
  const calls = { prompts: [] as any[], notices: [] as any[], tools: [] as any[] }
  const storage = new Map<string, unknown>()
  const hooks: Record<string, (event: any) => any> = {}
  const ctx = {
    options: {},
    location: { directory },
    agent: {
      transform: async (fn: (editor: any) => void) => fn({ update: () => {} }),
    },
    session: {
      prompt: async (input: any) => void calls.prompts.push(input),
      synthetic: async (input: any) => void calls.prompts.push(input),
      get: async (input: any) => {
        const id = typeof input?.sessionID === "string" ? input.sessionID : "ses_1"
        return { id, parentID: undefined, tokens: {} }
      },
      compact: async () => {},
      context: async () => [],
      hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb),
    },
    rpc: {
      register: async () => ({
        events: { emit: async (name: string, payload: any) => void calls.notices.push({ name, ...payload }) },
      }),
    },
    command: { transform: async (fn: (editor: any) => void) => fn({ add: () => {} }) },
    tool: {
      transform: async (fn: (editor: any) => void) => fn({ add: (tool: any) => calls.tools.push(tool), update: () => {}, remove: () => {}, list: () => calls.tools, namespace: () => {} }),
      hook: async (name: string, cb: (event: any) => any) => void (hooks[`tool:${name}`] = cb),
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => void storage.set(key, value),
      remove: async (key: string) => void storage.delete(key),
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      }),
    },
    event: { subscribe: async function* () {} },
  }
  return { ctx, calls, storage }
}

const toolContext = (sessionID: string) => ({
  sessionID,
  agent: "goal-loop",
  messageID: "msg_truthful",
  id: "call_truthful",
  signal: new AbortController().signal,
  progress: async () => {},
})

/** A cached judge child is required: without one, goal_msg_send never enters the judge reply path. */
function withJudge(ctx: any): void {
  evaluatorChildBySession.set("ses_owner", "ses_judge")
  ctx.session.get = async (input: any) => {
    const id = typeof input?.sessionID === "string" ? input.sessionID : "ses_1"
    return id === "ses_owner"
      ? { id, model: { providerID: "provider", id: "model" }, tokens: {} }
      : { id, parentID: undefined, tokens: {} }
  }
}

describe("goal_msg_send tells the truth when the judge cannot reply", () => {
  test("an unreadable judge answer sends the failure to the sender's inbox, not just the owner", async () => {
    const { ctx, calls, storage } = context(repository())
    withJudge(ctx)
    // A judge that produces no text: classifyJudgeText reports "judge returned no text" and there is no reply.
    ;(ctx as any).event = { subscribe: async function* () {} }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await send.execute({ to: "ses_judge", text: "please answer" }, toolContext("ses_owner"))
      expect(String(result.content)).toContain("no reply was delivered")
      expect(String(result.content)).not.toContain("sender was notified")

      const inbox = storage.get("goal/msg/v1/ses_owner") as any[]
      expect(inbox).toHaveLength(1)
      expect(inbox[0].from).toBe("ses_owner")
      expect(inbox[0].text).toContain("Judge could not produce a reply")
      const delivered = await read.execute({}, toolContext("ses_owner"))
      expect(delivered.content).toContain("Judge could not produce a reply")
      // The notice is addressed to the sender, not the judge owner that used to receive it.
      const notice = calls.notices.find((n: any) => n.title === "Judge reply failed")
      expect(notice?.sessionID).toBe("ses_owner")
      expect(notice?.message).toContain("judge returned no text")
    } finally {
      evaluatorChildBySession.delete("ses_owner")
      await dispose()
    }
  })

  test("a thrown judge failure is also reported to the sender and stated honestly", async () => {
    const { ctx, calls, storage } = context(repository())
    withJudge(ctx)
    const originalPrompt = ctx.session.prompt
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") throw new Error("judge prompt refused")
      return originalPrompt(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await send.execute({ to: "ses_judge", text: "please answer" }, toolContext("ses_owner"))
      expect(String(result.content)).toContain("no reply was delivered")
      expect(String(result.content)).not.toContain("sender was notified")

      const notice = calls.notices.find((n: any) => n.title === "Judge reply failed")
      expect(notice?.sessionID).toBe("ses_owner")
      expect(notice?.message).toContain("judge prompt refused")
      const delivered = await read.execute({}, toolContext("ses_owner"))
      expect(delivered.content).toContain("Judge could not produce a reply")
      expect(delivered.content).toContain("judge prompt refused")
      expect((storage.get("goal/msg/v1/ses_owner") as any[])).toHaveLength(0)
    } finally {
      evaluatorChildBySession.delete("ses_owner")
      await dispose()
    }
  })

  test("a judge that can reply still delivers the reply, not a failure notice", async () => {
    const { ctx, calls } = context(repository())
    withJudge(ctx)
    ;(ctx as any).event = {
      // Each subscribe() gets its own generator, so both the plugin pump and the judge's observer see the answer.
      subscribe: async function* () {
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: "the answer is 42" } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await send.execute({ to: "ses_judge", text: "what is the answer?" }, toolContext("ses_owner"))
      expect(String(result.content)).toContain("Judge replied")
      expect(String(result.content)).not.toContain("no reply was delivered")
      expect(calls.notices.some((n: any) => n.title === "Judge reply failed")).toBe(false)
      expect((await read.execute({}, toolContext("ses_owner"))).content).toContain("the answer is 42")
    } finally {
      evaluatorChildBySession.delete("ses_owner")
      await dispose()
    }
  })
})

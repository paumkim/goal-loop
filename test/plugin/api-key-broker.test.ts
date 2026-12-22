import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { registerHooks } from "../../src/plugin/host-hooks.ts"
import { registerApiTool } from "../../src/plugin/goal-loop/api-tool.ts"
import { createProviderKeyStore } from "../../src/runtime/provider-keys.ts"
import { context, repository, cleanupRepositories, settle } from "./helpers"

const SECRET = "provider-test-key"
const roots: string[] = []
const scratchRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-loop-api-keys-"))
  roots.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})
afterAll(cleanupRepositories)

const withKeysDir = async <T>(root: string, fn: () => Promise<T>): Promise<T> => {
  const previous = process.env.GOAL_LOOP_API_KEYS_DIR
  process.env.GOAL_LOOP_API_KEYS_DIR = root
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.GOAL_LOOP_API_KEYS_DIR
    else process.env.GOAL_LOOP_API_KEYS_DIR = previous
  }
}

const withFetch = async <T>(impl: typeof fetch, fn: () => Promise<T>): Promise<T> => {
  const original = globalThis.fetch
  globalThis.fetch = impl
  try {
    return await fn()
  } finally {
    globalThis.fetch = original
  }
}

const toolContext = (sessionID: string) => ({
  sessionID,
  agent: "build",
  messageID: "msg",
  id: "call",
  signal: new AbortController().signal,
  progress: async () => {},
})

const walkFiles = (dir: string): string[] => {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else out.push(full)
  }
  return out
}

const fakeLog = { info() {}, warn() {}, error() {}, debug() {} }

type ScriptedEvent = { readonly id: string; readonly type: string; readonly data: { readonly sessionID: string } }

function scriptEventStream(ctx: any): { push: (event: ScriptedEvent) => void } {
  const queue: ScriptedEvent[] = []
  const waiters: Array<() => void> = []
  ctx.event.subscribe = async function* ({ signal }: { signal?: AbortSignal }) {
    while (!signal?.aborted) {
      const event = queue.shift()
      if (event) {
        yield event
        continue
      }
      await new Promise<void>((resolve) => {
        const wake = () => resolve()
        waiters.push(wake)
        signal?.addEventListener("abort", wake, { once: true })
      })
    }
  }
  return {
    push: (event: ScriptedEvent) => {
      queue.push(event)
      for (const wake of waiters.splice(0)) wake()
    },
  }
}

describe("provider API key broker", () => {
  test("an @api prompt directive stores the key encrypted and goal_api_request uses it", async () => {
    const root = scratchRoot()
    await withKeysDir(root, async () => {
      const world = context(repository())
      const dispose = await (plugin as any).setup(world.ctx)
      try {
        const promptEvent: any = { sessionID: "ses_api", prompt: { text: "@api: Empero https://api.example.test/v1: provider-test-key" } }
        await world.hooks.prompt!(promptEvent)
        expect(promptEvent.prompt.text).not.toContain(SECRET)
        expect(promptEvent.prompt.text).toContain('API credential stored for provider "Empero"')
        expect(promptEvent.prompt.text).toContain("https://api.example.test/v1")
        for (const file of walkFiles(root)) expect(readFileSync(file, "utf8")).not.toContain(SECRET)

        const tool = world.calls.tools.find((entry: any) => entry.name === "goal_api_request")
        expect(tool).toBeDefined()
        const calls: Array<{ url: string; init: RequestInit | undefined }> = []
        await withFetch(
          (async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), init })
            return new Response('{"models":["m1"]}', { status: 200 })
          }) as typeof fetch,
          async () => {
            const result = await tool.execute({ provider: "empero", path: "/models" }, toolContext("ses_api"))
            expect(result.content).toContain("HTTP 200")
            expect(result.content).toContain('"models":["m1"]')
            expect(result.content).not.toContain(SECRET)
          },
        )
        expect(calls).toHaveLength(1)
        expect(calls[0]!.url).toBe("https://api.example.test/v1/models")
        expect((calls[0]!.init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`)

        const listEvent: any = { sessionID: "ses_api", prompt: { text: "@api: list" } }
        await world.hooks.prompt!(listEvent)
        expect(listEvent.prompt.text).toContain("Empero")
        expect(listEvent.prompt.text).not.toContain(SECRET)

        const removeEvent: any = { sessionID: "ses_api", prompt: { text: "@api: remove Empero" } }
        await world.hooks.prompt!(removeEvent)
        expect(removeEvent.prompt.text).toContain("Removed")
        const afterRemove = await tool.execute({ provider: "Empero", path: "/models" }, toolContext("ses_api"))
        expect(afterRemove.content).toContain("No stored API credential")
      } finally {
        await dispose?.()
      }
    })
  })

  test("an @api directive inline with task text keeps the task and strips the key", async () => {
    const root = scratchRoot()
    await withKeysDir(root, async () => {
      const world = context(repository())
      const dispose = await (plugin as any).setup(world.ctx)
      try {
        const event: any = {
          sessionID: "ses_inline",
          prompt: {
            text: "call the provider API for me\n@api: Empero https://api.example.test/v1: provider-test-key\nreport the result",
          },
        }
        await world.hooks.prompt!(event)
        expect(event.prompt.text).toContain("call the provider API for me")
        expect(event.prompt.text).toContain("report the result")
        expect(event.prompt.text).not.toContain(SECRET)
        expect(event.prompt.text).toContain("goal_api_request")
      } finally {
        await dispose?.()
      }
    })
  })

  test("resolves a base URL from the host provider catalog when the directive omits one", async () => {
    const root = scratchRoot()
    await withKeysDir(root, async () => {
      const world = context(repository())
      ;(world.ctx as any).model = {
        provider: {
          list: () => [
            {
              provider: { id: "empero", name: "Empero", settings: { baseURL: "https://catalog.example.test/v1" } },
              models: new Map(),
            },
          ],
        },
      }
      const dispose = await (plugin as any).setup(world.ctx)
      try {
        const promptEvent: any = { sessionID: "ses_catalog", prompt: { text: "@api: Empero: provider-test-key" } }
        await world.hooks.prompt!(promptEvent)
        expect(promptEvent.prompt.text).toContain("Base URL: https://catalog.example.test/v1")
        const tool = world.calls.tools.find((entry: any) => entry.name === "goal_api_request")
        const calls: string[] = []
        await withFetch(
          (async (url: string | URL | Request) => {
            calls.push(String(url))
            return new Response('{"ok":true}', { status: 200 })
          }) as typeof fetch,
          async () => {
            const result = await tool.execute({ provider: "Empero" }, toolContext("ses_catalog"))
            expect(result.content).toContain("HTTP 200")
          },
        )
        expect(calls).toEqual(["https://catalog.example.test/v1/"])
      } finally {
        await dispose?.()
      }
    })
  })

  test("a malformed @api directive is stripped and stores nothing", async () => {
    const root = scratchRoot()
    await withKeysDir(root, async () => {
      const world = context(repository())
      const dispose = await (plugin as any).setup(world.ctx)
      try {
        const event: any = { sessionID: "ses_bad", prompt: { text: "@api: provider-test-key-without-colon" } }
        await world.hooks.prompt!(event)
        expect(event.prompt.text).not.toContain("provider-test-key-without-colon")
        expect(event.prompt.text).toContain("@api directive ignored")
        const tool = world.calls.tools.find((entry: any) => entry.name === "goal_api_request")
        const result = await tool.execute({}, toolContext("ses_bad"))
        expect(result.content).toContain("No API credentials are stored")
      } finally {
        await dispose?.()
      }
    })
  })

  test("keys are session-scoped and removed when the session is deleted", async () => {
    const root = scratchRoot()
    await withKeysDir(root, async () => {
      const world = context(repository())
      const stream = scriptEventStream(world.ctx)
      const dispose = await (plugin as any).setup(world.ctx)
      try {
        const promptEvent: any = { sessionID: "ses_owner", prompt: { text: "@api: Empero: provider-test-key" } }
        await world.hooks.prompt!(promptEvent)
        const tool = world.calls.tools.find((entry: any) => entry.name === "goal_api_request")
        const otherSession = await tool.execute({ provider: "Empero" }, toolContext("ses_other"))
        expect(otherSession.content).toContain("No stored API credential")
        const ownList = await tool.execute({}, toolContext("ses_owner"))
        expect(ownList.content).toContain("Empero")

        stream.push({ id: "deleted-owner", type: "session.deleted", data: { sessionID: "ses_owner" } })
        await settle(50)
        const afterDelete = await tool.execute({}, toolContext("ses_owner"))
        expect(afterDelete.content).toContain("No API credentials are stored")
        expect(walkFiles(join(root, "entries"))).toEqual([])
      } finally {
        await dispose?.()
      }
    })
  })

  test("research-only mode removes goal_api_request from the tool set", async () => {
    const root = scratchRoot()
    await withKeysDir(root, async () => {
      const world = context(repository())
      const dispose = await (plugin as any).setup(world.ctx)
      try {
        await world.hooks.prompt!({ sessionID: "ses_research", prompt: { text: "research" } } as any)
        const generateEvent: any = {
          sessionID: "ses_research",
          tools: { goal_api_request: { description: "x", input: {} }, read: { description: "x", input: {} } },
        }
        await world.hooks.generate!(generateEvent)
        expect("goal_api_request" in generateEvent.tools).toBe(false)
        expect("read" in generateEvent.tools).toBe(true)
      } finally {
        await dispose?.()
      }
    })
  })

  test("probe mode strips directives without writing and refuses the tool", async () => {
    const root = join(scratchRoot(), "provider-keys")
    const providerKeys = createProviderKeyStore({ rootDir: root })
    const hooks: Record<string, (event: any) => any> = {}
    const hookCtx = {
      session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) },
    }
    await registerHooks({
      ctx: hookCtx,
      commit: { required: false },
      nestedHeadless: false,
      messaging: { count: async () => 0 },
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      resetPending: new Map<string, string>(),
      coldReplay: { summary: "", metadata: { recent: "" } },
      providerKeys,
      probe: true,
    } as any)
    const event: any = { sessionID: "ses_probe", prompt: { text: "@api: Empero: provider-test-key" } }
    await hooks.prompt!(event)
    expect(event.prompt.text).not.toContain(SECRET)
    expect(event.prompt.text).toContain("probe (read-only) mode")
    expect(await providerKeys.list("ses_probe")).toEqual([])
    expect(existsSync(root)).toBe(false)

    const tools: any[] = []
    const toolCtx = {
      tool: {
        transform: async (fn: (editor: any) => void) =>
          fn({ add: (tool: any) => tools.push(tool), update: () => {}, remove: () => {}, list: () => tools, namespace: () => {} }),
      },
    }
    await registerApiTool({
      ctx: toolCtx as any,
      log: fakeLog,
      probe: true,
      providerKeys,
      resolveProviderBaseURL: () => undefined,
    })
    const result = await tools[0]!.execute({ provider: "Empero" }, toolContext("ses_probe"))
    expect(result.content).toContain("probe (read-only) mode")
  })
})

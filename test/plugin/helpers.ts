/**
 * Shared fixtures and setup for `test/plugin/*.test.ts`.
 *
 * These helpers build throwaway repositories, a stand-in OpenCode plugin context, and the
 * judge/evidence shapes the plugin expects. They were lifted verbatim from the former
 * `plugin.test.ts` monolith so each topic file can share one copy.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** The reply line is the stable marker of an email-like message wake; the body itself varies. */
export const isMessageWake = (prompt: { text?: unknown }): boolean =>
  String(prompt?.text ?? "").includes("— reply: goal_msg_send to")

/** Repositories created by repository()/repositoryWithBranch(), removed by cleanupRepositories(). Test files register it via afterAll: `process.on("exit")` never fires under `bun test`, and a module-level afterAll here would only fire for the first importing file. */
const repositoryDirs: string[] = []
export function cleanupRepositories(): void {
  for (const dir of repositoryDirs) rmSync(dir, { recursive: true, force: true })
  repositoryDirs.length = 0
}

/** A throwaway git repository with a `dev` branch. */
export function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-loop-"))
  repositoryDirs.push(dir)
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  return dir
}
/** A throwaway git repository whose only branch is `branch` (HEAD points there). */
export function repositoryWithBranch(branch: string): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-loop-moved-"))
  repositoryDirs.push(dir)
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", branch), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), `ref: refs/heads/${branch}\n`)
  return dir
}

/** A throwaway git repository that ships the coordinator package, i.e. a coordinator repository. */
export function coordinatorRepository(): string {
  const dir = repository()
  mkdirSync(join(dir, "packages/coordinator/bin"), { recursive: true })
  writeFileSync(join(dir, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
  return dir
}

/** A coordinator repo plus a linked worktree with the same .git pointer/commondir git writes for a real one. */
export function coordinatorWorktree(): { main: string; worktree: string } {
  const main = coordinatorRepository()
  mkdirSync(join(main, ".goal-loop/coordinator"), { recursive: true })
  const worktree = join(main, "worktree", "wt-lease")
  mkdirSync(worktree, { recursive: true })
  const gitDir = join(main, ".git", "worktrees", "lease")
  mkdirSync(gitDir, { recursive: true })
  writeFileSync(join(gitDir, "commondir"), "../..\n")
  writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`)
  return { main, worktree }
}

export const standbyToolContext = (sessionID: string) => ({
  sessionID,
  agent: "goal-loop",
  messageID: "msg_standby",
  id: "call_standby",
  signal: new AbortController().signal,
  progress: async () => {},
})

/** Capture the plugin's 2s standby tick so a test can drive it deterministically. */
export function captureStandbyTick(ctx: any, storage: Map<string, unknown>): { tick: () => void; restore: () => void } {
  const real = globalThis.setInterval
  let tick: (() => void) | undefined
  ;(globalThis as any).setInterval = (fn: () => void, ms?: number) => {
    // Only the standby watcher's 2s tick is captured; later intervals (e.g. the 5s work-loop
    // watcher) must not hijack the capture by registering last.
    if (ms === 2_000) tick = fn
    return { unref() {} }
  }
  ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...storage.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value })),
  })
  return { tick: () => tick!(), restore: () => { globalThis.setInterval = real } }
}

export const settle = async (ticks = 20) => {
  for (let i = 0; i < ticks; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

export interface FakeSessionMetadata {
  readonly projectID?: string
  readonly directory?: string
}

/**
 * A stand-in for the OpenCode plugin context.
 *
 * Only the parts the plugin touches are implemented, and every call is recorded so the test can assert on what
 * the plugin asked the host to do.
 */
export function context(directory: string, options: Record<string, unknown> = {}) {
  const calls = { prompts: [] as any[], creates: [] as any[], commands: [] as any[], notices: [] as any[], agents: [] as any[], tools: [] as any[], compacts: [] as string[], rpc: undefined as { contract: unknown; handlers: any } | undefined }
  const hooks: Record<string, (event: any) => any> = {}
  const storage = new Map<string, unknown>()
  /** Tests can map a session id to its parent to exercise session-tagged message routing. */
  const sessionParents = new Map<string, string>()
  /** Host-shaped project metadata; empty strings model unavailable identity fields. */
  const sessionMetadata = new Map<string, FakeSessionMetadata>()
  const ctx = {
    options,
    location: { directory },
    agent: {
      transform: async (fn: (editor: any) => void) => fn({
        update: (id: string, update: (agent: any) => void) => {
          const agent: any = { id, name: "", description: "", mode: "primary", hidden: false, permissions: [] }
          update(agent)
          calls.agents.push(agent)
        },
      }),
    },
    session: {
      create: async (input?: any) => {
        calls.creates.push(input ?? {})
        return { id: "ses_created_1" }
      },
      prompt: async (input: any) => void calls.prompts.push(input),
      synthetic: async (input: any) => void calls.prompts.push(input),
      get: async (input: any) => {
        const id = typeof input?.sessionID === "string" ? input.sessionID : "ses_1"
        const metadata = sessionMetadata.get(id)
        const sessionDirectory = metadata?.directory ?? directory
        const projectID = metadata && "projectID" in metadata ? metadata.projectID : `project:${sessionDirectory}`
        return {
          id,
          parentID: sessionParents.get(id),
          tokens: {},
          ...(projectID === undefined ? {} : { projectID }),
          location: { directory: sessionDirectory },
        }
      },
      compact: async (input: any) => void calls.compacts.push(input.sessionID),
      context: async () => [],
      hook: async (name: string, callback: (event: any) => any) => void (hooks[name] = callback),
    },
    rpc: {
      register: async (contract: unknown, handlers: any) => {
        calls.rpc = { contract, handlers }
        return { events: { emit: async (name: string, payload: any) => void calls.notices.push({ name, ...payload }) } }
      },
    },
    command: {
      transform: async (fn: (editor: any) => void) => fn({ add: (command: any) => calls.commands.push(command) }),
    },
    tool: {
      transform: async (fn: (editor: any) => void) => fn({
        add: (tool: any) => calls.tools.push(tool),
        update: () => {},
        remove: () => {},
        list: () => calls.tools,
        namespace: () => {},
      }),
      hook: async (name: string, fn: (event: any) => any) => void (hooks[`tool:${name}`] = fn),
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => void storage.set(key, value),
      remove: async (key: string) => void storage.delete(key),
      scan: async () => ({ entries: [] }),
    },
    event: {
      subscribe: async function* () {
        // Nothing to report; the plugin's event pump keeps waiting.
      },
    },
  }
  return { ctx, calls, hooks, storage, sessionParents, sessionMetadata }
}

/** A host context message carrying real evidence so the harness builds a non-empty judge summary. */
export function evidence(text: string) {
  return { type: "user", text, content: [{ type: "text", text }] }
}

/** Wait on wall-clock time: the judge child and its 250ms evidence-settle window are asynchronous. */
export async function waitFor(predicate: () => boolean, timeoutMs = 6_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until && !predicate()) await new Promise((r) => setTimeout(r, 20))
}
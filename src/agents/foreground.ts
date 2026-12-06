/**
 * Config-driven foreground wrappers, ported from the proven standalone plugins.
 *
 * Nothing here is active unless the host config explicitly sets `subagent.background: false` or
 * `shell.background: false` (see `./config.ts`). `registerForeground` is composed by
 * `registerAgents(ctx)` so the existing setup wiring carries the behavior with no new call site.
 */
import { readFileSync } from "node:fs"
import type { Plugin } from "@opencode/plugin"
import { readForegroundSettings, type ForegroundSettings } from "./config.ts"
export const FOREGROUND_TIMEOUT_MS = 24 * 60 * 60 * 1_000
export const MAX_FOREGROUND_OUTPUT = 200_000
type ToolResult = { output?: unknown; content?: unknown; metadata?: unknown }
type ToolContext = { signal?: AbortSignal }
type ToolExecute = (input: unknown, context: ToolContext) => Promise<ToolResult>
export interface ToolInfo {
  readonly name: string
  execute: ToolExecute
}
export interface ToolEditor {
  get(id: string): (ToolInfo & { readonly id: string }) | undefined
  update(id: string, update: (tool: ToolInfo) => void): void
}
/** Event payloads arrive either flat, under `properties` (v1), or under `data` (v2). */
const eventProps = (event: unknown): Record<string, unknown> | undefined => {
  if (!event || typeof event !== "object") return undefined
  const e = event as Record<string, unknown>
  const props = e.properties ?? e.data ?? e
  return props && typeof props === "object" ? (props as Record<string, unknown>) : undefined
}
/** The child session id a subagent/task tool result exposes. */
export function childSessionID(result: ToolResult | undefined): string | undefined {
  const output = result?.output
  if (!output || typeof output !== "object") return undefined
  const id = (output as Record<string, unknown>).sessionID
  return typeof id === "string" ? id : undefined
}
/** Last assistant text from a `message.updated` event, or undefined for any other event. */
export function assistantTextFromEvent(event: unknown): string | undefined {
  const props = eventProps(event)
  const info = props?.info
  if (!info || typeof info !== "object") return undefined
  const message = info as Record<string, unknown>
  if (message.type !== "assistant" || !Array.isArray(message.content)) return undefined
  const text = (message.content as unknown[])
    .filter((part): part is { type: "text"; text: string } => {
      if (!part || typeof part !== "object") return false
      const p = part as Record<string, unknown>
      return p.type === "text" && typeof p.text === "string" && p.text.length > 0
    })
    .map((part) => part.text)
    .join("\n\n")
    .trim()
  return text || undefined
}
export function sessionIDOf(event: unknown): string | undefined {
  const id = eventProps(event)?.sessionID
  return typeof id === "string" ? id : undefined
}
export interface SubagentTextBuffer {
  ingest(event: unknown): void
  latest(sessionID: string): string | undefined
}
/**
 * Buffer final assistant text per child session from registration time, so a child that finishes
 * before the wait begins still has its text. Only the last few messages per session are kept.
 */
export function createSubagentTextBuffer(limit = 8): SubagentTextBuffer {
  const texts = new Map<string, string[]>()
  return {
    ingest(event) {
      const sessionID = sessionIDOf(event)
      if (!sessionID) return
      const text = assistantTextFromEvent(event)
      if (!text) return
      const prior = texts.get(sessionID) ?? []
      texts.set(sessionID, [...prior, text].slice(-limit))
    },
    latest(sessionID) {
      return texts.get(sessionID)?.at(-1)
    },
  }
}
/** Await `wait()` but let the tool-call abort signal win. */
async function waitUnlessAborted(wait: () => Promise<unknown>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) {
    await wait()
    return
  }
  let stop: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new Error("foreground wait aborted"))
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
  })
  try {
    await Promise.race([wait(), aborted])
  } finally {
    signal.removeEventListener("abort", stop!)
  }
}
export interface SubagentWaitDeps {
  readonly wait: (sessionID: string) => Promise<unknown>
  readonly latestText: (sessionID: string) => string | undefined
}
/**
 * Restore the v1 foreground `task` contract: the call returns only after the child goes idle, and
 * the output is the child's final assistant text.
 */
export function wrapSubagentExecute(original: ToolExecute, deps: SubagentWaitDeps): ToolExecute {
  return async (input, context) => {
    const result = await original(input, context)
    const sessionID = childSessionID(result)
    if (!sessionID) return result
    try {
      await waitUnlessAborted(() => deps.wait(sessionID), context?.signal)
    } catch (error) {
      // A user stop ends the wait; the buffered text (if any) is still returned.
      // Any other wait failure must not look like that stop: warn (fenced, matching the
      // console.warn posture of registerForeground below) so a host wait error is diagnosable
      // instead of silently returning buffered or placeholder text.
      if (!context?.signal?.aborted) {
        try {
          console.warn("foreground subagent wait failed; returning buffered text", { sessionID, error: String(error) })
        } catch {
          // The buffered-text fallback below is the contract; logging is best-effort.
        }
      }
    }
    const final = deps.latestText(sessionID)
    return {
      ...result,
      output: final ?? "Subagent completed without a text response.",
      metadata: { ...(result.metadata && typeof result.metadata === "object" ? result.metadata : {}), foreground: true },
    }
  }
}
export interface ShellWaitDeps {
  /** Resolve once `shell.exited` names the shell. */
  readonly waitExit: (shellID: string) => Promise<void>
  /** Read a shell's output file. Defaults to `readFileSync`. */
  readonly readOutput?: (path: string) => string | undefined
}
const readOutputFile = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8").slice(-MAX_FOREGROUND_OUTPUT)
  } catch (error) {
    // The inline-output fallback in `wrapShellExecute` is the contract, but an unreadable
    // streamed-output file must not pass as a shell that simply produced that partial text:
    // warn (fenced, matching the console.warn posture of the subagent wait above) so the
    // lost output is diagnosable instead of silently replaced.
    try {
      console.warn("foreground shell output read failed; returning inline output", { path, error: String(error) })
    } catch {
      // The inline-output fallback is the contract; logging is best-effort.
    }
    return undefined
  }
}
/**
 * Keep shell/bash foreground: force `background: false` and a 24h timeout so the stock 2-minute
 * auto-background never fires. If the host still reports a running background shell, wait for its
 * exit and return the streamed output so no stray notice arrives later.
 */
export function wrapShellExecute(original: ToolExecute, deps: ShellWaitDeps): ToolExecute {
  return async (input, context) => {
    const foregroundInput = { ...(input && typeof input === "object" ? input : {}), background: false, timeout: FOREGROUND_TIMEOUT_MS }
    const result = await original(foregroundInput, context)
    const output = result?.output
    if (!output || typeof output !== "object") return result
    const out = output as Record<string, unknown>
    const shellID = out.shellID
    const metadata = result.metadata && typeof result.metadata === "object" ? (result.metadata as Record<string, unknown>) : {}
    if (typeof shellID !== "string" || metadata.status !== "running") return result
    await deps.waitExit(shellID)
    let text = typeof out.output === "string" ? out.output : ""
    if (typeof out.outputPath === "string") text = (deps.readOutput ?? readOutputFile)(out.outputPath) ?? text
    const { shellID: _id, ...rest } = out
    return {
      output: { ...rest, output: text, status: "completed", foreground: true },
      content: [{ type: "text", text }],
      metadata: { ...metadata, status: "completed", foreground: true },
    }
  }
}
export interface ForegroundDeps {
  readonly subagent: SubagentWaitDeps
  readonly shell: ShellWaitDeps
}
/**
 * Apply the wrappers to the named native tools and their aliases. With stock settings (both
 * foreground flags false) no tool is touched.
 */
export function applyForeground(editor: ToolEditor, settings: ForegroundSettings, deps: ForegroundDeps): void {
  // A host (or a test double) may expose a transform editor without lookup/update; there is
  // nothing to wrap in that case, and failing here would break plugin startup.
  if (typeof editor.get !== "function" || typeof editor.update !== "function") return
  if (settings.subagentForeground) {
    for (const id of ["subagent", "task"]) {
      const info = editor.get(id)
      if (!info) continue
      const original = info.execute
      editor.update(id, (tool) => {
        tool.execute = wrapSubagentExecute(original, deps.subagent)
      })
    }
  }
  if (settings.shellForeground) {
    for (const id of ["shell", "bash"]) {
      const info = editor.get(id)
      if (!info) continue
      const original = info.execute
      editor.update(id, (tool) => {
        tool.execute = wrapShellExecute(original, deps.shell)
      })
    }
  }
}
interface ShellExits {
  ingest(event: unknown): void
  waitExit(shellID: string): Promise<void>
}
/** Track `shell.exited` from registration time so a fast command cannot be missed. */
export function createShellExits(): ShellExits {
  const exited = new Set<string>()
  const waiters = new Map<string, () => void>()
  return {
    ingest(event) {
      const id = eventProps(event)?.id
      if (typeof id !== "string") return
      exited.add(id)
      waiters.get(id)?.()
      waiters.delete(id)
    },
    waitExit(shellID) {
      if (exited.has(shellID)) return Promise.resolve()
      return new Promise<void>((resolve) => waiters.set(shellID, resolve))
    },
  }
}
/**
 * Register the foreground behavior. Does nothing (and subscribes to nothing) when the host config
 * leaves stock background semantics in place.
 */
export async function registerForeground(
  ctx: Plugin.Context,
  settings: ForegroundSettings = readForegroundSettings({
    onError: (error) => console.warn("host config read failed; foreground opt-in may be missed", { error: String(error) }),
  }),
): Promise<void> {
  if (!settings.subagentForeground && !settings.shellForeground) return
  const buffer = createSubagentTextBuffer()
  const shellExits = createShellExits()
  let wrapped = false
  await ctx.tool.transform((editor) => {
    const target = editor as unknown as ToolEditor
    if (typeof target.get !== "function" || typeof target.update !== "function") return
    applyForeground(target, settings, {
      subagent: { wait: (sessionID) => ctx.session.wait({ sessionID }), latestText: buffer.latest },
      shell: { waitExit: shellExits.waitExit },
    })
    wrapped = true
  })
  // Only listen once a wrapper is live: subscriptions cost an event-stream consumer, and a host
  // whose tool editor cannot be inspected has nothing to wait on.
  if (!wrapped) return
  void (async () => {
    try {
      for await (const event of ctx.event.subscribe()) {
        buffer.ingest(event)
        shellExits.ingest(event)
      }
    } catch (error) {
      // The event stream closing never blocks tool registration, but this is the only feed for the
      // buffered subagent text and shell exits above, and it never resubscribes: a silent drop
      // freezes both wrappers (placeholder subagent text, a shell wait that never resolves) with
      // no trace. Warn (fenced, matching the console.warn posture above) so the drop is diagnosable;
      // it fires at most once because the loop has ended.
      try {
        console.warn("foreground event stream failed; buffered text and shell exits will stop updating", { error: String(error) })
      } catch {
        // Registration already happened; logging is best-effort.
      }
    }
  })()
}
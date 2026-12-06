/**
 * Shared lifecycle for harness-owned subagent children (judge and arm-time planner).
 *
 * A child is created once per working session, reused across generations, registered with the
 * background tracker, and released on failure/abort. The caller owns the event-stream decision
 * (what counts as a terminal event) and parses the result; this module owns the plumbing both
 * children used to duplicate line for line.
 */
import type { Plugin } from "@opencode/plugin"
import type { SessionPromptInput } from "@opencode/client"
import type { ModelRef } from "../core/foundation/types.ts"
import { enqueueSerialized } from "../core/foundation/serial-queue.ts"

type Host = Pick<Plugin.Context, "location" | "session">

/**
 * One generation at a time per goal owner. The verdict and the arm-time planner share that owner's child session,
 * so two overlapping runs would both collect the other's text deltas and finish on the other's terminal event —
 * the planner could then hand the parent a verdict instead of a condition. The chain is keyed by owner, not child
 * id: the child may not exist yet when the second generation is admitted.
 */
export const generationChains = new Map<string, Promise<unknown>>()

/** The host client type omits the per-prompt model override the plugin uses to follow /model switches. */
type ChildPromptInput = SessionPromptInput & { readonly model: ModelRef }

/** Fields the harness reads from host child events; narrowed once at the subscription boundary. */
export type ChildEvent = {
  readonly type: string
  readonly data?: {
    readonly sessionID?: string
    readonly delta?: unknown
    readonly error?: unknown
    readonly reason?: unknown
    readonly message?: unknown
  }
}

/** The per-generation state handed to the child's event observer. */
interface ChildRun {
  readonly id: string
  /** Aborts the child's event subscription. */
  readonly signal: AbortSignal
  abort(): void
  /** Resolves the generation wait with the text collected so far. */
  finish(value?: string): void
  /** Records a failure without aborting the subscription. */
  fail(error: unknown): void
  append(delta: string): void
  text(): string
}

/** Abort observer shared by the harness children: stop the event stream, then settle the generation wait. */
export function abortRunHandler(run: ChildRun, finishValue: () => string | undefined): () => void {
  return () => { run.abort(); run.finish(finishValue()) }
}

/** One generation on a cached harness-owned child. */
export async function spawnHostChild({
  host,
  cache,
  active,
  noteInternal,
  /** Agent identity registered with the background tracker; defaults to `agentID`. */
  internalAgent,
  sessionID,
  agentID,
  title,
  model,
  /** Required parent for the created session. Every harness child lives inside another session's family so it
   * appears in the terminal's subagents view; the judge and arm-time planner use their working session and the
   * nested loop planner uses the evaluator session. There is no parentless path: a standalone session would be
   * invisible in the TUI and would compete with the live session tree. */
  parentID,
  text: promptText,
  signal,
  observe,
  promptRejected,
  onRemoveError,
}: {
  host: Host
  cache: Map<string, string>
  active: Set<string>
  noteInternal: (id: string, agentID: string) => void
  /** Reports a failed abandoned-child removal; the orphaned host session is otherwise invisible. */
  onRemoveError?: (childID: string, error: unknown) => void
  internalAgent?: string
  sessionID: string
  agentID: string
  title: string
  model: ModelRef
  parentID: string
  text: string
  signal: AbortSignal
  observe: (run: ChildRun) => (() => void) | void
  promptRejected: (run: ChildRun, error: unknown) => void
}): Promise<{ text: string; id: string; failure: unknown; aborted: boolean }> {
  return enqueueSerialized(generationChains, sessionID, async () => {
    let id = cache.get(sessionID)
    if (!id) {
      id = (await host.session.create({ location: host.location, parentID, title, agent: agentID, model })).id
      cache.set(sessionID, id)
    }
    noteInternal(id, internalAgent ?? agentID)
    active.add(id)

    const child = new AbortController()
    let answer = ""
    let failure: unknown
    let finish!: (value?: string) => void
    const done = new Promise<string>((resolve) => { finish = (value) => resolve(value ?? answer) })
    const run: ChildRun = {
      id,
      signal: child.signal,
      abort: () => child.abort(),
      finish,
      fail: (error) => { if (failure === undefined) failure = error; finish() },
      append: (delta) => { answer += delta },
      text: () => answer,
    }

    let cleanup: (() => void) | void = () => {}
    try {
      cleanup = observe(run)
      // The signal must reach the host prompt: a child that ignores an external abort used to keep the
      // caller parked after `done` had resolved, defeating the timeout. Race so any abort converges.
      const input: ChildPromptInput = { sessionID: id, text: promptText, model }
      await Promise.race([
        host.session.prompt(input, { signal }).catch((error: unknown) => promptRejected(run, error)),
        done.then(() => undefined),
      ])
      const text = await done
      return { text, id, failure, aborted: signal.aborted }
    } finally {
      cleanup?.()
      active.delete(id)
      // A failed or interrupted generation may have left the child in a bad state; drop it so the next
      // generation starts from a clean child. Successful children stay cached and are reused.
      if ((failure !== undefined || signal.aborted) && cache.get(sessionID) === id) {
        cache.delete(sessionID)
        // Dropping the cache entry alone orphans the abandoned child in the host's session list, so
        // remove it too. Best-effort and unawaited: a hung or failing remove must never wedge or fail
        // this generation, and generations stay serialized per owner regardless. The failure still
        // surfaces through onRemoveError — it is the only trace that an orphan was left behind.
        const reportRemoveError = (error: unknown) => {
          try {
            onRemoveError?.(id, error)
          } catch {
            // Reporting runs in this finally block; a throwing reporter must not fail the generation.
          }
        }
        try {
          void host.session.remove?.({ sessionID: id })?.catch(reportRemoveError)
        } catch (error) {
          reportRemoveError(error)
        }
      }
    }
  })
}

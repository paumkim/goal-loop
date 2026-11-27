import type { BackgroundPort, BackgroundWork } from "./ports.ts"

interface BackgroundDeps {
  /** Parent session ID, or undefined for a root session. */
  parentOf(sessionID: string): Promise<string | undefined>
}

const MAX_DEPTH = 6

/** Tools whose background form leaves a headless child running after the tool call returns. */
const HEADLESS_DISPATCH_TOOLS = new Set(["headless_run", "headless_prompt", "headless_wait"])

/** The part of a host tool event the recognition needs; shaped so a fake event satisfies it in tests. */
export interface HeadlessToolEvent {
  readonly tool: string
  readonly sessionID: string
  readonly input: unknown
  readonly status: "completed" | "error"
}

export interface HeadlessToolSignal {
  readonly sessionID: string
  readonly name: string
  /** True when a dispatch started a child; false when a stop ended one. */
  readonly started: boolean
}

/**
 * Recognize the background form of a headless tool call. These children live in other OpenCode processes, so
 * none of their sessions or shells ever reaches this host's event stream: the tool hook is the only in-process
 * signal that work is in flight. A foreground call is not work to wait on — the owner's turn is still running —
 * and a failed call never started a child.
 */
export function headlessToolSignal(event: HeadlessToolEvent): HeadlessToolSignal | undefined {
  if (event.status !== "completed") return undefined
  const { tool, sessionID, input } = event
  if (tool !== "headless_stop" && !HEADLESS_DISPATCH_TOOLS.has(tool)) return undefined
  if (!input || typeof input !== "object") return undefined
  const fields = input as { name?: unknown; background?: unknown }
  if (typeof fields.name !== "string" || fields.name === "") return undefined
  if (tool === "headless_stop") return { sessionID, name: fields.name, started: false }
  return fields.background === true ? { sessionID, name: fields.name, started: true } : undefined
}

/**
 * Name carried by the synthetic report the headless plugin injects when a background child settles. The report
 * is the completion signal for a child that started in another process; clearing on it lets the deferred
 * verdict re-run instead of waiting for an idle check-in that may be 30 minutes away.
 */
export function headlessReportName(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined
  const name = (metadata as Record<string, unknown>).headless
  return typeof name === "string" && name !== "" ? name : undefined
}

/**
 * Fallback for hosts that do not surface synthetic metadata on the prompt hook: every injected report opens
 * with the same fixed header. Only the exact header matches, so an agent quoting an old report mid-text cannot
 * settle a newer dispatch by accident.
 */
export function headlessReportNameFromText(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined
  const match = /^Headless instance "([^"]+)" finished with status\b/.exec(text)
  return match?.[1]
}

/**
 * Knows whether a session still has background work: running descendant sessions (subagents) or running shells
 * it started. Everything is fed from the event stream; parent links are immutable, so they are cached and only
 * looked up for sessions created before the plugin started listening.
 */
export class BackgroundTracker implements BackgroundPort {
  private readonly running = new Set<string>()
  private readonly shells = new Map<string, string>()
  private readonly parents = new Map<string, string | null>()
  /**
   * Sessions goal-loop itself spawned, keyed by session id with the agent identity as the value. Both the judge
   * and the arm-time planner are parent-linked children of the goal owner, so without this registry `busy()` would
   * count them as workers the parent delegated and is waiting on — the evaluator would defer on its own verdict
   * child (or on the planner) instead of judging the finished turn. Registration is explicit and by id: a worker
   * session that happens to run the same agent is still counted.
   */
  private readonly internal = new Map<string, string>()
  /**
   * Headless children started in the background by each goal owner, keyed by the dispatching session id and then
   * by instance name. Names are unique inside one headless manager, so a second dispatch of the same name is a
   * rejected call rather than a second worker; the set only needs to remember whether the name is still pending.
   * These are virtual workers: they are counted like delegated subagents by `busy()` so every verdict deferral
   * that already trusts that signal covers them without a new gate.
   */
  private readonly headless = new Map<string, Set<string>>()

  constructor(private readonly deps: BackgroundDeps) {}

  /** A headless child was dispatched in the background; hold the owner's verdict until its report lands. */
  noteHeadless(sessionID: string, name: string): void {
    let names = this.headless.get(sessionID)
    if (names === undefined) {
      names = new Set()
      this.headless.set(sessionID, names)
    }
    names.add(name)
  }

  /** The child settled (injected report) or was stopped; drop it from the owner's pending work. */
  settleHeadless(sessionID: string, name: string): void {
    const names = this.headless.get(sessionID)
    if (names === undefined) return
    names.delete(name)
    if (names.size === 0) this.headless.delete(sessionID)
  }

  /** Number of background headless children still pending for a session. */
  headlessCount(sessionID: string): number {
    return this.headless.get(sessionID)?.size ?? 0
  }

  /** Mark a session as goal-loop-owned machinery, not a delegated worker. Idempotent for a reused child. */
  noteInternal(sessionID: string, agent: string): void {
    this.internal.set(sessionID, agent)
  }

  forgetInternal(sessionID: string): void {
    this.internal.delete(sessionID)
  }

  /** Agent identity of a goal-loop-owned session; undefined for a real worker session. */
  internalAgentOf(sessionID: string): string | undefined {
    return this.internal.get(sessionID)
  }

  executionStarted(sessionID: string) {
    this.running.add(sessionID)
  }

  executionEnded(sessionID: string) {
    this.running.delete(sessionID)
  }

  sessionCreated(sessionID: string, parentID: string | undefined) {
    this.parents.set(sessionID, parentID ?? null)
  }

  sessionDeleted(sessionID: string) {
    this.running.delete(sessionID)
    this.parents.delete(sessionID)
    this.headless.delete(sessionID)
    this.forgetInternal(sessionID)
    for (const [id, owner] of this.shells) if (owner === sessionID) this.shells.delete(id)
  }

  shellCreated(id: string, status: string, owner: unknown) {
    if (status === "running" && typeof owner === "string") this.shells.set(id, owner)
  }

  shellUpdated(id: string, status: string, owner: unknown) {
    if (status === "running") {
      // Running with a known owner: track it. Running without an owner: keep any existing entry.
      if (typeof owner === "string") this.shells.set(id, owner)
      return
    }
    // No status at all (a metadata-only update): keep tracking — the same defensive posture as the
    // owner branch. `shell.exited`/`shell.deleted` always end the shell explicitly.
    if (status === "") return
    this.shells.delete(id)
  }

  shellEnded(id: string) {
    this.shells.delete(id)
  }

  /**
   * Addresses of other parent agents known to be alive, i.e. the parent session id of every session that is
   * not in this session's own family. An address is the session's parent id (`agentIdFor` in the plugin), or
   * the session id itself for a root. Goal-loop's own children (judge, planner) are machinery, not peers.
   *
   * Read-only and in-memory: derived from immutable `parentID` links delivered by `session.created` and
   * removed by `session.deleted`. No storage scan, no message bodies, no host calls — a probe instance can
   * surface the same hint without writing anything.
   */
  otherParentAddresses(exclude: string): readonly string[] {
    const out = new Set<string>()
    for (const [id, parent] of this.parents) {
      if (id === exclude || this.internal.has(id)) continue
      const address = parent && parent !== id ? parent : id
      if (address !== exclude) out.add(address)
    }
    return [...out]
  }

  /** Ancestor session ids, nearest first. Cached links are immutable; depth is capped like `descendsFrom`. */
  async ancestorsOf(sessionID: string): Promise<readonly string[]> {
    const ancestors: string[] = []
    let current: string | undefined = sessionID
    for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
      const parent = await this.parent(current)
      if (!parent) break
      ancestors.push(parent)
      current = parent
    }
    return ancestors
  }

  async busy(sessionID: string): Promise<BackgroundWork> {
    let shells = 0
    for (const owner of this.shells.values()) if (owner === sessionID) shells++
    const headless = this.headless.get(sessionID)?.size ?? 0
    // Exclude goal-loop's own children (judge, planner). They descend from the goal owner but are machinery,
    // not background work the owner delegated and is waiting on; counting them self-defers the verdict.
    const others = [...this.running].filter((id) => id !== sessionID && !this.internal.has(id))
    if (others.length === 0) return { subagents: headless, shells }
    const checks = await Promise.all(others.map((id) => this.descendsFrom(id, sessionID)))
    return { subagents: checks.filter(Boolean).length + headless, shells }
  }

  private async descendsFrom(sessionID: string, ancestor: string): Promise<boolean> {
    let current: string | undefined = sessionID
    for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
      const parent = await this.parent(current)
      if (parent === ancestor) return true
      current = parent
    }
    return false
  }

  private async parent(sessionID: string): Promise<string | undefined> {
    const cached = this.parents.get(sessionID)
    if (cached !== undefined) return cached ?? undefined
    try {
      const parent = await this.deps.parentOf(sessionID)
      this.parents.set(sessionID, parent ?? null)
      return parent
    } catch {
      // Not cached: a failed lookup must not mark a subagent as a root forever.
      return undefined
    }
  }
}

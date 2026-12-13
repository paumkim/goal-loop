import type { BackgroundPort, BackgroundWork, Logger } from "./ports.ts"
import { errorSignature } from "../core/errors/index.ts"

interface BackgroundDeps {
  /** Parent session ID, or undefined for a root session. */
  parentOf(sessionID: string): Promise<string | undefined>
  /** Clock for execution-end stamps; defaults to `Date.now`. Tests pass a fake. */
  readonly now?: () => number
  /**
   * Optional: a rejecting parent lookup is reported here (once per session per failure run)
   * and then rejects `busy()` — unknown ancestry is not "not a descendant". Absent in
   * tests/probes that construct the tracker without a host logger; the rejection is unchanged.
   */
  readonly log?: Logger
}

const MAX_DEPTH = 6

/**
 * Knows whether a session still has background work: running descendant sessions (subagents) or running shells
 * it started. Everything is fed from the event stream; parent links are immutable, so they are cached and only
 * looked up for sessions created before the plugin started listening.
 */
export class BackgroundTracker implements BackgroundPort {
  private readonly running = new Set<string>()
  /** Last terminal-event time per session whose execution this instance saw end; cleared when a new execution starts. */
  private readonly endedAt = new Map<string, number>()
  private readonly shells = new Map<string, string>()
  private readonly parents = new Map<string, string | null>()
  /** Sessions whose last parent lookup failed and was already reported; cleared on success, creation, or deletion so a later failure reports again. */
  private readonly parentLookupFailures = new Set<string>()
  /**
   * Sessions goal-loop itself spawned, keyed by session id with the agent identity as the value. The Evaluator
   * child is a parent-linked child of the goal owner, so without this registry `busy()` would count it as a worker
   * the parent delegated and is waiting on — the evaluator would defer on its own verdict child instead of judging
   * the finished turn. Registration is explicit and by id: a worker session that happens to run the same agent is
   * still counted.
   */
  private readonly internal = new Map<string, string>()

  constructor(private readonly deps: BackgroundDeps) {}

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
    this.endedAt.delete(sessionID)
  }

  executionEnded(sessionID: string) {
    this.running.delete(sessionID)
    this.endedAt.set(sessionID, this.deps.now?.() ?? Date.now())
  }

  /**
   * True while an execution is in flight for the session itself, per terminal events only. Unlike the
   * controller's `running` marker — deleted 400ms after the last stream delta by the stream-idle judge
   * trigger and never re-added within the same execution — stream gaps and running tools do not clear
   * this: only `execution.succeeded`/`failed`/`interrupted` do. Per-instance like every tracker signal:
   * an execution that started before this instance loaded is invisible here (the host busy stamp is the
   * reload-proof signal for that span).
   */
  executionInFlight(sessionID: string): boolean {
    return this.running.has(sessionID)
  }

  /**
   * When this instance last saw the session's execution end (terminal event), if it observed one and no
   * newer execution has started since. Lets a caller discount a host busy stamp that predates this end:
   * the execution demonstrably finished here, so a still-`busy > idle` host stamp is the abort residue
   * (the host never stamped `idle`), not a live turn.
   */
  lastExecutionEndedAt(sessionID: string): number | undefined {
    return this.endedAt.get(sessionID)
  }

  sessionCreated(sessionID: string, parentID: string | undefined) {
    this.parents.set(sessionID, parentID ?? null)
    this.parentLookupFailures.delete(sessionID)
  }

  sessionDeleted(sessionID: string) {
    this.running.delete(sessionID)
    this.endedAt.delete(sessionID)
    this.parents.delete(sessionID)
    this.parentLookupFailures.delete(sessionID)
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
   * the session id itself for a root. Goal-loop's own Evaluator child is machinery, not a peer.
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

  async busy(sessionID: string): Promise<BackgroundWork> {
    let shells = 0
    for (const owner of this.shells.values()) if (owner === sessionID) shells++
    // Exclude goal-loop's own Evaluator child. It descends from the goal owner but is machinery, not background
    // work the owner delegated and is waiting on; counting it self-defers the verdict.
    const others = [...this.running].filter((id) => id !== sessionID && !this.internal.has(id))
    if (others.length === 0) return { subagents: 0, shells }
    const checks = await Promise.all(others.map((id) => this.descendsFrom(id, sessionID)))
    return { subagents: checks.filter(Boolean).length, shells }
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
      this.parentLookupFailures.delete(sessionID)
      this.parents.set(sessionID, parent ?? null)
      return parent
    } catch (error) {
      // Not cached: a failed lookup must not mark a subagent as a root forever. It must
      // still leave a trace — and it must NOT fold to undefined: that reads as "not a
      // descendant", so busy() undercounts to 0 and a verdict can land while the worker runs.
      // Unknown rejects instead; every busy() gate already fails closed on a rejected check
      // (defer/retry at evaluation, not-idle at the standby/idle probes). Report once per
      // session until a lookup succeeds (or the session is created/deleted and may fail
      // afresh); busy() runs per turn, so an unchanged repeat stays silent.
      if (!this.parentLookupFailures.has(sessionID)) {
        this.parentLookupFailures.add(sessionID)
        try {
          this.deps.log?.warn("background parent lookup failed", { sessionID, error: errorSignature(error) })
        } catch {
          // Fenced: reporting runs in the lookup's catch; a throwing logger must not mask
          // the lookup failure this throws.
        }
      }
      throw error
    }
  }
}

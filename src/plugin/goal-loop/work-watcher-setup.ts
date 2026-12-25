/**
 * Setup composition for the work watcher: probe gating, durable storage, the synthetic-resume
 * wake send, and rehydration of persisted arms — the wiring setup.ts used to inline.
 */
import { MARKER } from "../../core/prompts/shared.ts"
import { readPeerWait } from "../../core/coordinator/peer-wait.ts"
import { errorSignature } from "../../core/errors/index.ts"
import type { ModelRef } from "../../core/foundation/types.ts"
import type { StoragePort } from "../../runtime/ports.ts"
import type { BeltStep } from "./work-belt.ts"
import type { WorkFlow } from "./work-flow.ts"
import { createWorkLoopWatcher, type WorkLoopWatcher, type WorkModelNotice, type WorkModelPort } from "./work-watcher.ts"

export interface SetupWorkWatcherDeps {
  /** Probe mode keeps the watcher memory-only and never wakes unattended. */
  readonly probe: boolean
  readonly storage: StoragePort
  readonly now: () => number
  /** True only when the session has no execution, tool work, shell, or subagent in flight. */
  readonly isIdle: (sessionID: string) => Promise<boolean>
  /**
   * Live coordinator state file; when present the watcher parks a session whose submitted
   * lease is waiting on a peer merge instead of waking it every idle minute.
   */
  readonly coordinatorStatePath?: string
  readonly synthetic: (input: {
    sessionID: string
    text: string
    description?: string
    metadata?: Record<string, string | number | boolean>
    delivery?: "steer" | "queue"
    resume?: boolean
  }) => Promise<void>
  /** Clear research-only tool restrictions when a wake enters implementation. */
  readonly clearResearchMode?: (sessionID: string) => Promise<void>
  /** Model catalog/session-model access for adaptive wakes; absent keeps the model-blind wake. */
  readonly models?: WorkModelPort
  /** Models the wake may auto-switch to (the user's curated set); absent/empty allows the whole catalog. */
  readonly workModels?: readonly ModelRef[]
  /** One notice per automatic model switch, park, or resolution failure. */
  readonly notify?: (sessionID: string, notice: WorkModelNotice) => void
  /** Belt resolved for the session's project; absent keeps the goal-loop default rotation. */
  readonly belt?: readonly BeltStep[]
  /** Per-session belt at arm/wake time, including the resolved flow (see `WorkLoopWatcherDeps.beltFor`). */
  readonly beltFor?: (sessionID: string, flow?: WorkFlow) => Promise<readonly BeltStep[] | undefined>
  /** Handoff-note presence at wake build (see `WorkLoopWatcherDeps.handoffPendingFor`); absent keeps the lookup instruction. */
  readonly handoffPendingFor?: (sessionID: string) => Promise<boolean | undefined>
  /** Recorded tool-error/warning digest at wake build (see `WorkLoopWatcherDeps.issuesFor`). */
  readonly issuesFor?: (sessionID: string) => Promise<string | undefined>
  /** Consume the issues a delivered wake carried (see `WorkLoopWatcherDeps.consumeIssues`). */
  readonly consumeIssues?: (sessionID: string) => void | Promise<void>
  /** The flow plug behind the `WorkFlow` socket (see `WorkLoopWatcherDeps.flow`); absent keeps the maintain default. */
  readonly flow?: WorkFlow
  /** Per-session flow resolution at arm/wake time (see `WorkLoopWatcherDeps.flowFor`); absent keeps `flow`. */
  readonly flowFor?: (sessionID: string) => Promise<WorkFlow | undefined>
  /** Plugin-side cold reset before a report wake; absent keeps the agent-mediated fallback. */
  readonly resetContext?: (sessionID: string, recap: string) => Promise<void>
  readonly log?: { warn: (message: string, fields?: Record<string, unknown>) => void }
}

export function createSetupWorkWatcher(deps: SetupWorkWatcherDeps): WorkLoopWatcher {
  const coordinatorStatePath = deps.coordinatorStatePath
  const watcher = createWorkLoopWatcher({
    enabled: !deps.probe,
    storage: deps.probe ? undefined : deps.storage,
    now: deps.now,
    isIdle: deps.isIdle,
    ...(coordinatorStatePath === undefined ? {} : {
      // One small state read per tick only while the session waits on a merge; the heartbeat it
      // carries is what keeps the park honest (see WorkLoopWatcherDeps.peerWait).
      peerWait: (sessionID: string) => readPeerWait(coordinatorStatePath, sessionID, {
        nowMs: deps.now(),
        onError: (error) => deps.log?.warn("goal coordinator state read failed", { error: errorSignature(error) }),
      }),
    }),
    send: async (sessionID, text) => {
      // Synthetic with explicit `resume: true`: the wake must start an execution in the idle
      // session; a plain steer prompt leaves admission to the host default and the session can
      // park without ever running the cycle.
      await deps.synthetic({ sessionID, text, description: "work loop wake", metadata: { source: MARKER }, delivery: "steer", resume: true })
    },
    noteModelSwitch: async (sessionID, text) => {
      // No resume: a note must never start a turn; the steer only lands it in the running one.
      await deps.synthetic({ sessionID, text, metadata: { source: MARKER }, delivery: "steer", resume: false })
    },
    ...(deps.models ? { models: deps.models } : {}),
    ...(deps.workModels ? { workModels: deps.workModels } : {}),
    ...(deps.notify ? { notify: deps.notify } : {}),
    ...(deps.belt ? { belt: deps.belt } : {}),
    ...(deps.beltFor ? { beltFor: deps.beltFor } : {}),
    ...(deps.handoffPendingFor ? { handoffPendingFor: deps.handoffPendingFor } : {}),
    ...(deps.issuesFor ? { issuesFor: deps.issuesFor } : {}),
    ...(deps.consumeIssues ? { consumeIssues: deps.consumeIssues } : {}),
    ...(deps.resetContext ? { resetContext: deps.resetContext } : {}),
    ...(deps.clearResearchMode ? { clearResearchMode: deps.clearResearchMode } : {}),
    ...(deps.flow ? { flow: deps.flow } : {}),
    ...(deps.flowFor ? { flowFor: deps.flowFor } : {}),
    log: deps.log,
  })
  // A fresh instance (reload/restart) starts with an empty cache: pull persisted arms in now so
  // the timer and the first tick see them without waiting for a tick boundary. Never rejects.
  void watcher.hydrate()
  return watcher
}

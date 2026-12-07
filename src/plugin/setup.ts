/**
 * Composition root for the server plugin: setup() wiring plus the small helpers it owns.
 * The concern modules (agents, commands, hooks) are imported directly so there is no cycle through the facade.
 */
import { join } from "node:path"
import { abortableSleep } from "../core/foundation/abort-sleep.ts"
import { estimateContextTokens, inputWindow } from "../core/judging/context-size.ts"
import { Plugin } from "@opencode/plugin"
import { createHarness, evaluatorChildBySession } from "../harness.ts"
import { generationChains } from "./host-child.ts"
import { registerHooks } from "./host-hooks.ts"
import { ensureStartupScaffold, hasJq, pluginRootFromMeta, resolveCoordinatorBin } from "../core/foundation/bootstrap.ts"
import { isNestedHeadless, resolveConfig } from "../core/foundation/config.ts"
import { coordinatorRoot, findRepository, resolveCommitPolicy, resolveProjectRoot } from "../core/coordinator/git.ts"
import { parseBool } from "../core/parse.ts"
import { withStandbyActivity } from "../core/coordinator/coordinator-wait.ts"
import type { UsageSnapshot, WorkLoopSnapshot } from "../core/foundation/types.ts"
import { createRpcHandlers } from "../runtime/rpc-handlers.ts"
import { GoalRpc } from "../runtime/rpc.ts"
import { BackgroundTracker } from "../runtime/background.ts"
import { AutoCompactor } from "../runtime/compactor.ts"
import { GoalController } from "../runtime/controller.ts"
import { Evaluator } from "../runtime/evaluator.ts"
import { createGoalMirror, mirrorEnabledForEnv } from "../core/judging/mirror.ts"
import { systemClock, type EmitterPort, type Logger, type SessionPort } from "../runtime/ports.ts"
import { GoalStore } from "../runtime/store.ts"
import { withFileSink } from "../core/telemetry/file-log.ts"
import { registerAgents } from "./agents.ts"
import { queueStatus, startQueueLoop, stopQueueLoop, type QueueStartInput, type QueueStartResult } from "./goal-loop/queue-adapter.ts"
import { createSetupWorkWatcher, WORK_WATCHER_TICK_MS } from "./goal-loop/work-watcher.ts"
import { createBareLoopHandler, registerCommands } from "./commands.ts"
import { hostSessionBusy, registerToolHooks, registerTools, setupMessaging, startEventPump, startStandbyWatcher } from "./hooks/index.ts"

const PLUGIN_ID = "goal-loop"

/**
 * The cold window installed by `/reset-context`. OpenCode's transcript builder replays a completed compaction's
 * `native.messages` *instead of* its summary (`to-llm-message.ts`, `case "compaction"`). An upstream host labels a
 * completed compaction that carries `native.messages` "Provider compaction"; that is the unwanted divider, and it
 * is hardcoded in the host TUI with no slot, theme token or config key to override. Patching the host source or the
 * installed binary would fix the text but would write outside this repo and would not survive a reinstall, so the
 * plugin avoids the trigger instead: no native window, an empty summary, and an empty kept range replay as an empty
 * `<conversation-checkpoint>` — still a cold start, but the host renders its generic "Compaction" divider.
 *
 * `metadata.recent` is set explicitly because `SessionRecentText.kept()` reads it: an unset value could inherit a
 * kept range from the compaction being replaced and pull old text back into the checkpoint.
 */
export const COLD_REPLAY = { summary: "", metadata: { recent: "" } }

/**
 * Hard cap on the agent-written handoff recap used by `goal_reset_context`. The agent supplies the recap itself so
 * the plugin never grows a summary; bounding it keeps a reset from re-inflating the context prefill. Counts code
 * points, like the condition-length gate in the parser. 900 (not 600) since the work-loop recap also carries the
 * one-shot passing-note instruction; per-cycle facts beyond that belong in `.goal-loop/handoff.md`, not the recap.
 */
export const RECAP_MAX_LINES = 10
export const RECAP_MAX_CHARS = 900

/**
 * Budget for the *native* evaluator child's evidence digest. Deliberately far below the generation judge's
 * `maxTranscriptChars` (20k): a native child gets the condition explicitly and only needs the worker's latest
 * tool evidence. A large digest in a long-lived session carried prior verdicts about other conditions and
 * drowned out the real one (see renderParentSummary).
 */
const EVALUATION_SUMMARY_CHARS = 4_000

/**
 * The worker's reply can still be landing when the turn ends and the harness builds the judge prompt (a small model
 * once delegated first and wrote its "hi" answer 25 ms later). When the first parent-context read has no usable
 * evidence, wait this bounded window and re-read so the judge scores the turn's real output, not an empty summary.
 * Abortable so a killed goal never parks the verdict.
 */
const EVALUATION_SETTLE_MS = 250
const settle = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve()
  const onAbort = () => { clearTimeout(timer); resolve() }
  const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve() }, ms)
  signal.addEventListener("abort", onAbort, { once: true })
})

/** Keep the provider's classification text (429 / "free usage limit" / "rate limit") on an evaluator failure so the
 * controller can pause a quota error instead of retrying it as a generic unreadable verdict. */
function asEvaluatorError(value: unknown): Error {
  if (value instanceof Error) return value
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>
    const status = typeof record.status === "number" ? `status ${record.status} ` : ""
    const error = new Error(`evaluator child failed (${status}${String(record.message ?? record.type ?? record.error ?? JSON.stringify(record))})`)
    // A provider quota error is an object whose 429/code lives in structured fields, not in the message text
    // ("slow down" carries no quota phrase). Flattening to a string alone drops that signal, so the tightened
    // isUsageLimitError would miss a genuine quota and retry instead of pausing. Carry the structured fields
    // onto the Error so the detector reads the same 429/code it would have read before flattening.
    for (const key of ["status", "code", "type", "name", "error"] as const) {
      const field = record[key]
      if (typeof field === "string" || typeof field === "number") {
        Object.defineProperty(error, key, { value: field, enumerable: true, configurable: true })
      }
    }
    return error
  }
  return new Error(`evaluator child failed (${String(value)})`)
}

function createLogger(): Logger {
  const tag = `[${PLUGIN_ID}]`
  // One writer for every level: the level name is data here, so the plugin has a single tagged console call
  // site rather than a per-level statement.
  const write = (level: "info" | "warn" | "error" | "debug", message: string, value?: Record<string, unknown>) =>
    console[level](tag, message, ...(value ? [value] : []))
  return {
    info: (message, value) => write("info", message, value),
    warn: (message, value) => write("warn", message, value),
    error: (message, value) => write("error", message, value),
    debug: (message, value) => write("debug", message, value),
  }
}

function toUsage(info: { cost?: number; tokens?: Partial<{ input: number; output: number; reasoning: number; cache: { read: number; write: number } }> }): UsageSnapshot {
  const tokens = info.tokens ?? {}
  return {
    cost: info.cost ?? 0,
    input: tokens.input ?? 0,
    output: tokens.output ?? 0,
    reasoning: tokens.reasoning ?? 0,
    cacheRead: tokens.cache?.read ?? 0,
    cacheWrite: tokens.cache?.write ?? 0,
  }
}

/** Runs a verification command via the user's shell, capturing combined output (tail kept). Never touches plugin storage. */
export function createVerifier() {
  return {
    async verify({ command, cwd, timeoutMs, signal }: { command: string; cwd: string; timeoutMs: number; signal: AbortSignal }) {
      const MAX = 16_000
      // Detached, so the command owns its process group and the budget can kill the whole tree, not just the
      // shell. Measured before this fix: `bash -c 'sleep 3; echo hi'` under a 200ms budget returned at 3003ms —
      // SIGKILL reached only the shell, and the surviving `sleep` still held stdout, so the drain waited for it.
      // A command that starts a server would have waited forever.
      const child = Bun.spawn(["bash", "-c", command], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        env: process.env,
        detached: true,
      })
      let output = ""
      const append = (text: string) => {
        output = (output + text).slice(-MAX)
      }
      const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = []
      // Both streams are drained concurrently: an unread pipe fills the OS buffer and blocks the child.
      const read = async (stream: typeof child.stdout) => {
        if (!stream) return
        // One streaming decoder per stream: stdout and stderr chunks interleave, so a shared decoder
        // would let one stream complete the other's split multi-byte sequence and corrupt both.
        const decoder = new TextDecoder()
        const reader = stream.getReader()
        readers.push(reader)
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
              append(decoder.decode(value, { stream: true }))
              armSilenceTimer()
            }
          }
        } catch {
          // stream closed by kill
        }
      }
      let timedOut = false
      // Kill the group, then cancel the drains. Cancelling matters as much as the kill: a descendant that
      // survives the sweep (or a pipe the kernel has not closed yet) must not stall the very budget that
      // just fired — the result is the tail captured so far, never an open-ended wait.
      const killTree = () => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL")
          else child.kill("SIGKILL")
        } catch {
          try {
            child.kill("SIGKILL")
          } catch {
            // already gone
          }
        }
        for (const reader of readers) {
          try {
            void reader.cancel().catch(() => {})
          } catch {
            // already released
          }
        }
      }
      // Silence window, not a wall clock — the native provider chunkTimeout semantics transplanted to a
      // process stream: every output chunk re-arms the window, so total runtime is unbounded while the
      // command keeps progressing and only a command that has gone quiet for `timeoutMs` is killed.
      // `timeoutMs: 0` disables the window and waits for exit (caller abort only, like session.wait).
      let timer: ReturnType<typeof setTimeout> | undefined
      const armSilenceTimer = () => {
        if (timeoutMs <= 0) return
        clearTimeout(timer)
        timer = setTimeout(() => {
          timedOut = true
          killTree()
        }, timeoutMs)
      }
      armSilenceTimer()
      const onAbort = () => killTree()
      // Only arm on a live signal: an already-aborted signal never fires its listener, so a cancel that landed
      // between the controller's signal and this spawn would otherwise have run the command to completion.
      if (signal.aborted) onAbort()
      else signal.addEventListener("abort", onAbort, { once: true })
      try {
        const [code] = await Promise.all([child.exited, read(child.stdout), read(child.stderr)])
        return { code, output, timedOut }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        signal.removeEventListener("abort", onAbort)
      }
    },
  }
}

/**
 * Return a planner scope only when it was distilled for the condition being judged.
 *
 * A goal can be armed without a fresh plan (planner quota/timeout, /goal clear followed by /goal, a raw
 * /loop directive). The previous goal's scope must not leak into the new goal's evaluation request,
 * so the stored plan is paired with the condition it belongs to.
 */
export function planScopeFor(
  stored: { condition: string; scope: "trivial" | "code" } | undefined,
  condition: string,
): "trivial" | "code" | undefined {
  return stored?.condition === condition ? stored.scope : undefined
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const log = withFileSink(createLogger(), process.env.OPENCODE_GOAL_LOG_FILE)
    const config = resolveConfig(ctx.options, process.env, (error) => log.warn("goal config has invalid shape; using defaults", { error: String(error) }))
    const lifetime = new AbortController()
    // Env flag: `1/true/yes/on` (case-insensitive) enables; anything else is off.
    // Probe mode makes plugin storage read-only. Garbage values fall back to off (preserved
    // behavior) but leave a trace; blank reads as unset, silently.
    const probeRaw = process.env.OPENCODE_GOAL_PROBE
    const probeParsed = parseBool(probeRaw)
    const probe = probeParsed === true
    if (probeRaw !== undefined && probeRaw.trim() !== "" && probeParsed === undefined) {
      log.warn("OPENCODE_GOAL_PROBE has unrecognized value; probe mode stays off", { value: probeRaw })
    }
    // Nested headless children are workers of a live goal owner. They share its directory and plugin
    // storage, so arming a goal there would start a second evaluator on the same work with a different
    // judge prefix and digest. The owner's live TUI judge stays the only verdict authority.
    const nestedHeadless = isNestedHeadless(process.env)

    await registerAgents(ctx)

    // Startup scaffold: provision an idempotent, ready-to-use workflow on bootstrap (git repos get
    // coordinator/workplace layout, goal runtime dirs, workflow docs/templates, and gitignore rules;
    // non-git dirs get runtime-only setup). Never overwrites user content, never breaks goal arming.
    let coordinatorBin: string | undefined
    let coordinatorStatePath: string | undefined
    try {
      const pluginRoot = pluginRootFromMeta(import.meta.dir)
      const repository = findRepository(ctx.location.directory)
      // The coordinator CLI anchors state at the main checkout (`git worktree list` first entry), not at the
      // current worktree. A session moved into wt/<slug> must read the same live state file the CLI writes,
      // or its standby record never sees its own submitted lease reach the FIFO head.
      if (repository) coordinatorStatePath = join(coordinatorRoot(repository), ".goal-loop/coordinator/state.json")
      // Anchor the scaffold at the git root: launching from a subfolder (e.g. docs/) must not create
      // .goal-loop in that subfolder. resolveProjectRoot returns the repo root for a subfolder and the
      // directory itself outside a repo, so the runtime-only path still applies there.
      const projectRoot = resolveProjectRoot(ctx.location.directory)
      const startup = ensureStartupScaffold({ projectRoot, pluginRoot, learningPath: config.learning.path })
      if (startup.created.length > 0 || startup.notes.length > 0) {
        log.info("startup scaffold", { created: startup.created, existing: startup.existing, notes: startup.notes })
      } else {
        log.info("startup scaffold", { created: [], existing: startup.existing.length, notes: startup.notes })
      }
      if (repository) {
        coordinatorBin = resolveCoordinatorBin(pluginRoot, coordinatorRoot(repository))
        const jq = hasJq()
        if (config.commit.enabled && config.commit.coordinator !== false && jq !== true) {
          log.warn(jq === false ? "jq not found; coordinator state requires jq" : "could not check for jq; coordinator state requires jq")
        }
      }
    } catch (error) {
      log.warn("startup scaffold failed", { error: String(error) })
    }
    const commit = resolveCommitPolicy(config.commit, ctx.location.directory, coordinatorBin, (error) => log.warn("coordinator config read failed; using defaults", { error: String(error) }))
    log.info("commit rule", { required: commit.required, branch: commit.branch, mode: commit.mode ?? "direct", reason: commit.reason })

    // ---- ports onto the OpenCode context
    const session: SessionPort = {
      prompt: async ({ sessionID, text, delivery, files, agents, skills }) => {
        await ctx.session.prompt({ sessionID, text, delivery, files, agents, skills } as Parameters<typeof ctx.session.prompt>[0])
      },
      synthetic: async (input) => {
        await ctx.session.synthetic(input as Parameters<typeof ctx.session.synthetic>[0])
      },
      usage: async (sessionID) => toUsage(await ctx.session.get({ sessionID })),
      compact: async (sessionID, opts) => {
        // A cold compact marks the session so the compaction hook installs COLD_REPLAY instead of a
        // generated summary. On failure drop the mark so a later ordinary compaction keeps its normal
        // summary. Ordinary auto-compaction never passes `cold`.
        if (opts?.cold) resetPending.set(sessionID, "")
        try {
          await ctx.session.compact({ sessionID } as Parameters<typeof ctx.session.compact>[0])
        } catch (error) {
          if (opts?.cold) resetPending.delete(sessionID)
          throw error
        }
      },
    }

    const harness = createHarness({
      ctx,
      log,
      lifetime,
      probe,
      nestedHeadless,
      controller: () => controller,
      background: () => background,
      emit: () => emit,
      noteInternal: (id, agent) => background.noteInternal(id, agent),
      asEvaluatorError,
      settle,
      planScopeFor,
      EVALUATION_SUMMARY_CHARS,
      EVALUATION_SETTLE_MS,
      sleep: abortableSleep,
    })
    const { evaluatorChildren, seenBackgroundResults, isPluginReport, isInjectedPrompt, spawnEvaluator, evaluatorContext, nativeVerdict, sessionModel, arm } = harness

    const evaluator = new Evaluator(
      {
        nativeVerdict,
        modelGenerate: async (sessionID, model, prompt, signal) => {
          const { text } = await spawnEvaluator(sessionID, model, prompt, signal)
          return text
        },
        context: evaluatorContext,
        sessionModel,
      },
      config.evaluator,
      commit,
      log,
    )

    const background = new BackgroundTracker({
      parentOf: async (sessionID) => (await ctx.session.get({ sessionID })).parentID,
      log,
      now: () => systemClock.now(),
    })

    // RPC is registered after the controller exists; events emitted before that are simply dropped.
    let emit: EmitterPort = { changed: () => {}, notice: () => {} }
    // Stable forwarder for the `tab` event (new-session tabs). Tools hold `(id) => emitTab(id)`, so the
    // late assignment after rpc.register is picked up without a mutable emitter capture.
    let emitTab: (sessionID: string) => void = () => {}
    const emitter: EmitterPort = {
      changed: (sessionID, goal) => emit.changed(sessionID, goal),
      notice: (notice) => emit.notice(notice),
    }

    if (probe) log.warn("probe mode: goal storage is read-only (OPENCODE_GOAL_PROBE); restore() will not persist anything")
    const store = new GoalStore(ctx.storage, (error) => log.error("goal storage failed", { error: String(error) }), { readOnly: probe })

    const messaging = setupMessaging({
      ctx,
      log,
      probe,
      lifetime,
      // Pass the stable forwarder, not the mutable `emit` binding: RPC registers after setupMessaging,
      // so a by-value capture of `emit` here would keep the initial no-op emitter forever.
      emit: emitter,
      sessionModel,
      spawnEvaluator,
    })
    const { addStandby, releaseStandby, isStandby, proveStandbyScan, agentIdFor, pendingMessageWakes, deliverMessageWake, replayMessageWakes, replyViaJudge } = messaging

    // Sessions whose next compaction must replay a cold context: the explicit /reset-context command or the
    // `goal_reset_context` tool. The value is the handoff recap ("" for the command); the hook consumes the
    // entry exactly once and copies it into a per-session checkpoint, so an ordinary auto-compaction keeps
    // its normal summary. A Map keeps
    // concurrent sessions independent; each caller drops its own mark when compact() fails.
    const resetPending = new Map<string, string>()
    // First context request after a reset: trim checkpoint `<recent-context>` once. See registerHooks.
    const resetTrimSessions = new Set<string>()

    await registerTools({
      ctx,
      log,
      probe,
      coordinatorStatePath,
      session,
      messaging: messaging.messaging,
      agentIdFor,
      replyViaJudge,
      deliverMessageWake,
      pendingMessageWakes,
      resetPending,
      recapMaxLines: RECAP_MAX_LINES,
      recapMaxChars: RECAP_MAX_CHARS,
      emitTab: (sessionID) => emitTab(sessionID),
    })
    await registerToolHooks({
      ctx,
      log,
      agentIdFor,
      coordinatorBin,
    })
    // The compactor tracks in-flight host compactions and emits lifecycle notices; the controller is independent.
    // The compactor is assigned before the hooks can call it, so the deferred closure is safe.
    let compactor!: AutoCompactor
    const controller: GoalController = new GoalController({
      config,
      directory: ctx.location.directory,
      commit,
      // A goal follows its session across directories; re-resolve the commit rule for the new checkout so the
      // agent's directives name the right branch and coordinator policy after a move.
      commitFor: (directory) => resolveCommitPolicy(config.commit, directory, coordinatorBin, (error) => log.warn("coordinator config read failed; using defaults", { error: String(error) })),
      session,
      evaluator,
      background: withStandbyActivity(background, isStandby),
      store,
      emitter,
      verifier: createVerifier(),
      // The HUD meter reads against the same model window OpenCode v2 compacts against. Resolve the
      // session's selected model in the host catalog and apply OpenCode's inputWindow(limit) rule.
      // Best-effort: an unknown model/window simply leaves contextLimit absent.
      contextLimit: async (sessionID) => {
        const ref = (await ctx.session.get({ sessionID })).model
        if (!ref) return undefined
        const { data: models } = await ctx.model.list()
        const model = models.find((m) => m.providerID === ref.providerID && (m.id === ref.id || m.modelID === ref.id))
        const window = inputWindow(model?.limit)
        return window > 0 ? window : undefined
      },
      estimateContext: async (sessionID) => estimateContextTokens((await ctx.session.context({ sessionID })) as readonly unknown[]),
      context: async (sessionID) => (await ctx.session.context({ sessionID })) as readonly unknown[],
      clock: systemClock,
      log,
    })
    compactor = new AutoCompactor({
      emitter,
      clock: systemClock,
      log,
    })

    // ---- RPC for clients (status line, dialogs, palette actions)
    // Work-loop status is registered through a stable forwarder for the same reason as emitTab:
    // the watcher is built below, after registration, and the late assignment must be picked up.
    let workStatusOf: (sessionID: string) => WorkLoopSnapshot | undefined = () => undefined
    const rpc = await ctx.rpc.register(GoalRpc, createRpcHandlers({ controller, log, workStatus: (sessionID) => workStatusOf(sessionID) }))
    const quiet = (error: unknown) => log.warn("goal event emit failed", { error: String(error) })
    emitTab = (sessionID) => void rpc.events.emit("tab", { sessionID }).catch(quiet)
    // Backstop mirror of the latest snapshot: the TUI reads it when both RPC paths are wedged (see core/mirror.ts).
    // Disabled in probe mode (read-only storage) and by a canonical false spelling (0/false/no/off, any
    // case, trimmed) in OPENCODE_GOAL_MIRROR; garbage/empty/unset keep it enabled (warned below).
    // Best-effort, never throws.
    const mirrorEnv = process.env.OPENCODE_GOAL_MIRROR
    const mirrorEnabled = !probe && mirrorEnabledForEnv(mirrorEnv)
    if (!probe && mirrorEnv !== undefined && mirrorEnv.trim() !== "" && parseBool(mirrorEnv) === undefined) {
      try {
        log.warn("OPENCODE_GOAL_MIRROR has unrecognized value; mirror remains enabled", { value: mirrorEnv })
      } catch {
        // The never-throws contract outranks the log line.
      }
    }
    const mirror = mirrorEnabled ? createGoalMirror() : undefined
    emit = {
      changed: (sessionID, goal) => {
        if (mirror) {
          try {
            if (goal) mirror.write(goal)
            else mirror.remove(sessionID)
          } catch (error) {
            log.warn("goal mirror write failed", { error: String(error) })
          }
        }
        return void rpc.events.emit("changed", { sessionID, goal }).catch(quiet)
      },
      notice: (notice) => void rpc.events.emit("notice", { ...notice }).catch(quiet),
    }

    const { handleBareLoop, updateTimers } = createBareLoopHandler({ ctx, config, probe, lifetime, emit, controller })

    // Tick failures used to vanish inside the adapter: a persistently broken heartbeat tick stalled
    // the queue loop with no trace in the plugin log. Both admission paths start through this
    // wrapper so the reporter's session is the loop owner and the line lands in the file sink too.
    const startQueueLoopWithTickReport = (input: QueueStartInput): QueueStartResult =>
      startQueueLoop({
        ...input,
        onTickError: input.onTickError ?? ((sessionID, error) => log.warn("goal queue loop tick failed", { sessionID, error: String(error) })),
      })

    await registerCommands({
      ctx,
      config,
      nestedHeadless,
      controller,
      emit,
      session,
      arm,
      resetPending,
      handleBareLoop,
      startQueueLoop: startQueueLoopWithTickReport,
      stopQueueLoop,
      queueStatus,
    })

    // Work-loop watcher: armed by a bare `work` prompt, disarmed by `stop`. Its idle probe is the
    // standby wait's composition (executing flag + host busy stamps + live shells/subagents), so a
    // wake can only land after 1 minute of complete idleness — never into an active session.
    // Which probe component currently blocks an armed session, logged once per change: without this a
    // permanently-blocked idle probe (leaked shell, stale host busy stamp) fails silently forever.
    const workIdleBlockers = new Map<string, string>()
    const noteIdleBlocker = (sessionID: string, blocker: string): void => {
      if (workIdleBlockers.get(sessionID) === blocker) return
      workIdleBlockers.set(sessionID, blocker)
      log.warn("goal work-loop idle blocked", { sessionID, blocker })
    }
    const workWatcher = createSetupWorkWatcher({
      probe,
      // Armed state is durable (plugin storage), not instance memory: the host reloads this
      // plugin on project file changes — a work cycle ends by landing one — and an in-memory
      // arm died in that reload, before the timer could paint or the wake could fire.
      storage: ctx.storage,
      now: () => systemClock.now(),
      isIdle: async (sessionID) => {
        if (controller.isExecuting(sessionID)) {
          noteIdleBlocker(sessionID, "executing")
          return false
        }
        try {
          // Terminal-event-fed in-flight flag: unlike `controller.isExecuting` above (dropped 400ms
          // after the last stream delta, never re-added within the same execution), stream gaps and
          // running tools do not clear it — only the execution's own terminal event does.
          if (background.executionInFlight(sessionID)) {
            noteIdleBlocker(sessionID, "execution-in-flight")
            return false
          }
          // The host busy stamp is the only signal spanning a whole execution (and the only one that
          // survives a plugin reload), so its age alone must never discount it: a stamp older than a
          // minute is a live long turn far more often than abort residue, and between tool calls the
          // two in-memory probes above/below both read idle — an age discount woke busy sessions on a
          // 60s loop. Discount only on an observed end: this instance saw the execution's terminal
          // event at/after the stamp, so a still-`busy > idle` stamp is the compaction-abort residue
          // (the host never stamped `idle`), not a live turn.
          if (await hostSessionBusy(ctx, sessionID, { endedAfterMs: background.lastExecutionEndedAt(sessionID) })) {
            noteIdleBlocker(sessionID, "host-busy")
            return false
          }
          const work = await background.busy(sessionID)
          if (work.subagents + work.shells > 0) {
            noteIdleBlocker(sessionID, `background shells=${work.shells} subagents=${work.subagents}`)
            return false
          }
          workIdleBlockers.delete(sessionID)
          return true
        } catch (error) {
          // Note the blocker for the RPC snapshot, then rethrow: the work watcher owns the
          // fail-closed log line for a thrown idle probe, so swallowing it here would hide
          // a persistently failing host read behind an unlogged "probe-error".
          noteIdleBlocker(sessionID, "probe-error")
          throw error
        }
      },
      synthetic: async (input) => {
        await ctx.session.synthetic(input as Parameters<typeof ctx.session.synthetic>[0])
      },
      // The wake follows the session's live model. A model that failed under the loop is
      // replaced from the same catalog the HUD reads, and a manual switch clears its mark.
      models: {
        current: async (sessionID) => (await ctx.session.get({ sessionID })).model,
        list: async () => {
          const { data } = await ctx.model.list()
          return data.map((model) => ({
            providerID: model.providerID,
            id: model.id,
            ...(model.status ? { status: model.status } : {}),
            ...(typeof model.enabled === "boolean" ? { enabled: model.enabled } : {}),
            tools: model.capabilities?.tools,
          }))
        },
        switchTo: async (sessionID, model) => {
          await ctx.session.switchModel({ sessionID, model })
        },
      },
      notify: (sessionID, notice) => emitter.notice({ sessionID, kind: "loop", level: notice.level, title: notice.title, message: notice.message }),
      log,
    })
    // The TUI idle timer reads this over RPC: watcher state plus the probe blocker this closure owns.
    workStatusOf = (sessionID) => {
      const snapshot = workWatcher.snapshot(sessionID)
      return snapshot ? { ...snapshot, blocker: workIdleBlockers.get(sessionID) } : undefined
    }

    await registerHooks({
      ctx,
      config,
      controller,
      evaluator,
      nestedHeadless,
      onWorkStart: (sessionID) => {
        workWatcher.arm(sessionID)
        log.info("goal work-loop armed", { sessionID })
      },
      onWorkStop: (sessionID) => {
        workWatcher.stop(sessionID)
        workIdleBlockers.delete(sessionID)
      },
      messaging: messaging.messaging,
      background,
      agentIdFor,
      handleBareLoop,
      startQueueLoop: startQueueLoopWithTickReport,
      stopQueueLoop,
      resetPending,
      resetTrimSessions,
      isInjectedPrompt,
      evaluatorChildren,
      seenBackgroundResults,
      isPluginReport,
      coldReplay: COLD_REPLAY,
    })

    const standbyWatcher = startStandbyWatcher({
      ctx,
      log,
      probe,
      lifetime: lifetime.signal,
      coordinatorStatePath,
      coordinatorBin,
      controller,
      messaging: messaging.messaging,
      // Raw tracker, not the controller's standby-wrapped port: a parked session counts as active work for
      // the evaluator, but it is exactly the idle session a merge wake should reach. Live shells and real
      // subagents are what make it still busy.
      isBusy: async (sessionID) => {
        const work = await background.busy(sessionID)
        return work.subagents + work.shells > 0
      },
      addStandby,
      releaseStandby,
      proveStandbyScan,
    })
    ;(standbyWatcher as { unref?: () => void }).unref?.()

    const workWatcherTimer = probe
      ? undefined
      : setInterval(() => {
          void workWatcher.tick().catch((error) => log.warn("goal work-loop watcher failed", { error: String(error) }))
        }, WORK_WATCHER_TICK_MS)
    ;(workWatcherTimer as { unref?: () => void } | undefined)?.unref?.()

    startEventPump({
      ctx, log, probe, lifetime, controller, background, compactor,
      onSessionReport: (sessionID) => workWatcher.noteReport(sessionID),
      // Work-loop model health: a failed wake turn and a model switch both reach the watcher,
      // so it can rotate away from a dead model and never override a manual selection.
      onSessionFailure: (sessionID, error) => workWatcher.noteFailure(sessionID, error),
      onSessionModelSelected: (sessionID, model) => workWatcher.noteModelSelected(sessionID, model),
      // These session-keyed maps otherwise keep an entry for every session that ever existed;
      // a deleted session's dedupe keys, pending wake retry, reset marks and idle blocker can
      // never be read again.
      onSessionDeleted: (sessionID) => {
        seenBackgroundResults.delete(sessionID)
        resetPending.delete(sessionID)
        resetTrimSessions.delete(sessionID)
        workIdleBlockers.delete(sessionID)
        for (const [address, pending] of pendingMessageWakes) {
          if (address === sessionID || pending.sessionID === sessionID) pendingMessageWakes.delete(address)
        }
      },
    })

    // Restore is started without blocking setup, but teardown must wait for it: otherwise it can adopt
    // goals and commit through a controller that dispose() has already invalidated and flushed.
    const restoring = controller.restore({ resume: !probe }).catch((error) => log.error("goal restore failed", { error: String(error) }))
    const restoringMessages = replayMessageWakes().catch((error) => log.warn("goal message wake restore failed", { error: String(error) }))
    log.info("ready", {
      evaluator: config.evaluator.mode,
      model: config.evaluator.model ?? (config.evaluator.inheritModel ? "session (inherited)" : "session"),
    })

    return async () => {
      lifetime.abort()
      clearInterval(standbyWatcher)
      if (workWatcherTimer) clearInterval(workWatcherTimer)
      evaluatorChildBySession.clear()
      // A generation chain is keyed by owner and self-deletes when settled, but a chain left hanging by a
      // generation still in flight at teardown must not follow a reloaded plugin into the same session id.
      generationChains.clear()
      for (const timer of updateTimers) clearTimeout(timer)
      updateTimers.clear()
      await restoring
      await restoringMessages
      await controller.dispose()
    }
  },
})

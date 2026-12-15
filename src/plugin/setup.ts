/**
 * Composition root for the server plugin: setup() wiring plus the small helpers it owns.
 * The concern modules (agents, commands, hooks) are imported directly so there is no cycle through the facade.
 */
import { join } from "node:path"
import { abortableSleep } from "../core/foundation/abort-sleep.ts"
import { isRecord } from "../core/foundation/record.ts"
import { safeTail } from "../core/foundation/text-boundary.ts"
import { estimateContextTokens, inputWindow } from "../core/judging/context-size.ts"
import { Plugin } from "@opencode/plugin"
import { createHarness, evaluatorChildBySession } from "../harness.ts"
import { generationChains } from "./host-child.ts"
import { registerHooks } from "./host-hooks.ts"
import { createRpcWiring, createSessionPorts } from "./host-adapters.ts"
import { ensureStartupScaffold, hasJq, pluginRootFromMeta, resolveCoordinatorBin } from "../core/foundation/bootstrap.ts"
import { ensureWorkspaceGeneration } from "../core/foundation/workspace-template.ts"
import { isNestedHeadless, resolveConfig } from "../core/foundation/config.ts"
import { coordinatorRoot, findRepository, resolveCommitPolicy, resolveProjectRoot } from "../core/coordinator/git.ts"
import { parseBool } from "../core/parse.ts"
import { errorMessage, errorSignature, formatValue } from "../core/errors/index.ts"
import { withStandbyActivity } from "../core/coordinator/coordinator-wait.ts"
import { BackgroundTracker } from "../runtime/background.ts"
import { AutoCompactor } from "../runtime/compactor.ts"
import { GoalController } from "../runtime/controller.ts"
import { Evaluator } from "../runtime/evaluator.ts"
import { systemClock, type Logger } from "../runtime/ports.ts"
import { GoalStore } from "../runtime/store.ts"
import { readRunState } from "../runtime/run-state.ts"
import { withFileSink } from "../core/telemetry/file-log.ts"
import { registerAgents } from "./agents.ts"
import { queueStatus, startQueueLoop, stopQueueLoop, type QueueStartInput, type QueueStartResult } from "./goal-loop/queue-adapter.ts"
import { createSetupWorkWatcher, WORK_WATCHER_TICK_MS } from "./goal-loop/work-watcher.ts"
import { createIdleProbe } from "./goal-loop/idle-probe.ts"
import { beltStepsFor } from "./goal-loop/work-belt.ts"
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
 * one-shot passing-note instruction; per-cycle facts beyond that belong in this session's handoff note, not the recap.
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
export function asEvaluatorError(value: unknown): Error {
  if (value instanceof Error) return value
  if (isRecord(value)) {
    // Rendering an unknown failure must never throw past this normalizer (a circular/BigInt record or a
    // throwing `message` getter would lose the structured fields copied below): `formatValue` renders
    // those shapes safely, and the guard covers the property reads themselves.
    try {
      const status = typeof value.status === "number" ? `status ${value.status} ` : ""
      const detail = value.message ?? value.type ?? value.error
      const rendered =
        detail === undefined || detail === null ? formatValue(value) : typeof detail === "string" ? detail : formatValue(detail)
      const error = new Error(`evaluator child failed (${status}${rendered})`)
      // A provider quota error is an object whose 429/code lives in structured fields, not in the message text
      // ("slow down" carries no quota phrase). Flattening to a string alone drops that signal, so the tightened
      // isUsageLimitError would miss a genuine quota and retry instead of pausing. Carry the structured fields
      // onto the Error so the detector reads the same 429/code it would have read before flattening.
      for (const key of ["status", "code", "type", "name", "error"] as const) {
        const field = value[key]
        if (typeof field === "string" || typeof field === "number") {
          Object.defineProperty(error, key, { value: field, enumerable: true, configurable: true })
        }
      }
      return error
    } catch {
      return new Error("evaluator child failed")
    }
  }
  return new Error(`evaluator child failed (${errorMessage(value)})`)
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

/** Runs a verification command (shell string via `bash -c`, argv array directly), capturing combined output (tail kept). Never touches plugin storage. */
export function createVerifier() {
  return {
    async verify({ command, cwd, timeoutMs, signal }: { command: string | readonly string[]; cwd: string; timeoutMs: number; signal: AbortSignal }) {
      const MAX = 16_000
      // Detached, so the command owns its process group and the budget can kill the whole tree, not just the
      // shell. Measured before this fix: `bash -c 'sleep 3; echo hi'` under a 200ms budget returned at 3003ms —
      // SIGKILL reached only the shell, and the surviving `sleep` still held stdout, so the drain waited for it.
      // A command that starts a server would have waited forever.
      const child = Bun.spawn(typeof command === "string" ? ["bash", "-c", command] : [...command], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        env: process.env,
        detached: true,
      })
      let output = ""
      const append = (text: string) => {
        output = safeTail(output + text, MAX)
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
        }, Math.min(timeoutMs, 2_147_483_647)) // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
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
    const log = withFileSink(createLogger(), process.env.GOAL_LOOP_LOG_FILE)
    // Run state is read before anything registers: a stopped goal-loop leaves the host exactly as it
    // found it (no agents, tools, hooks, scaffold, watchers or RPC). `goal-loop start` reverses it.
    const projectRoot = resolveProjectRoot(ctx.location.directory)
    const runState = readRunState(process.env, projectRoot)
    if (runState.stopped) {
      log.info("goal-loop is stopped; skipping setup", { markers: runState.markers })
      return
    }
    const config = resolveConfig(ctx.options, process.env, (error) => log.warn("goal config has invalid shape; using defaults", { error: errorSignature(error) }))
    const lifetime = new AbortController()
    // Env flag: `1/true/yes/on` (case-insensitive) enables; anything else is off.
    // Probe mode makes plugin storage read-only. Garbage values fall back to off (preserved
    // behavior) but leave a trace; blank reads as unset, silently.
    const probeRaw = process.env.GOAL_LOOP_PROBE
    const probeParsed = parseBool(probeRaw)
    const probe = probeParsed === true
    if (probeRaw !== undefined && probeRaw.trim() !== "" && probeParsed === undefined) log.warn("GOAL_LOOP_PROBE has unrecognized value; probe mode stays off", { value: probeRaw })
    // Nested headless children are workers of a live goal owner. They share its directory and plugin
    // storage, so arming a goal there would start a second evaluator on the same work with a different
    // judge prefix and digest. The owner's live TUI judge stays the only verdict authority.
    const nestedHeadless = isNestedHeadless(process.env)

    await registerAgents(ctx)

    // Startup scaffold: provision an idempotent, ready-to-use workflow on bootstrap (git repos get
    // coordinator/workplace layout, goal runtime dirs, workflow docs/templates, and gitignore rules;
    // non-git dirs get runtime-only setup). Never overwrites user content, never breaks goal arming.
    // Probe mode passes readOnly: a read-only instance seeds nothing into the project it inspects.
    let pluginRoot: string | undefined
    let coordinatorStatePath: string | undefined
    try {
      pluginRoot = pluginRootFromMeta(import.meta.dir)
      const repository = findRepository(ctx.location.directory)
      // The coordinator CLI anchors state at the main checkout (`git worktree list` first entry), not at the
      // current worktree. A session moved into wt/<slug> must read the same live state file the CLI writes,
      // or its standby record never sees its own submitted lease reach the FIFO head.
      if (repository) coordinatorStatePath = join(coordinatorRoot(repository), ".goal-loop/coordinator/state.json")
      // projectRoot anchors the scaffold at the git root: launching from a subfolder (e.g. docs/) must
      // not create .goal-loop there. resolveProjectRoot returns the repo root for a subfolder and the
      // directory itself outside a repo, so the runtime-only path still applies there.
      const startup = ensureStartupScaffold({ projectRoot, pluginRoot, learningPath: config.learning.path, readOnly: probe })
      if (!probe) {
        // Project-specific half of the workspace: an optional layout template plus the
        // commit-safety gitignore rules and an unborn-HEAD note. Best effort like the scaffold.
        const workspace = ensureWorkspaceGeneration(projectRoot, pluginRoot)
        startup.created.push(...workspace.created)
        startup.existing.push(...workspace.existing)
        startup.notes.push(...workspace.notes)
      }
      if (startup.created.length > 0 || startup.notes.length > 0) {
        log.info("startup scaffold", { created: startup.created, existing: startup.existing, notes: startup.notes })
      } else {
        log.info("startup scaffold", { created: [], existing: startup.existing.length, notes: startup.notes })
      }
      if (repository) {
        const jq = hasJq()
        if (config.commit.enabled && config.commit.coordinator !== false && jq !== true) {
          log.warn("jq unavailable; coordinator state requires jq", { jq })
        }
      }
    } catch (error) {
      log.warn("startup scaffold failed", { error: errorSignature(error) })
    }
    // Resolved per directory, never pinned per instance: a moved session must name its own
    // repo's seeded bin (plugin copy is fallback only), or foreign sessions run this repo's status.
    const coordinatorBinFor = (directory: string): string | undefined => {
      const repo = findRepository(directory)
      return resolveCoordinatorBin(pluginRoot, repo ? coordinatorRoot(repo) : undefined)
    }
    const pluginCoordinatorBin = resolveCoordinatorBin(pluginRoot, undefined)
    const commit = resolveCommitPolicy(config.commit, ctx.location.directory, coordinatorBinFor(ctx.location.directory), (error) => log.warn("coordinator config read failed; using defaults", { error: errorSignature(error) }))
    log.info("commit rule", { required: commit.required, branch: commit.branch, mode: commit.mode ?? "direct", reason: commit.reason })
    // The empty-belt rotation is the project's own checks, not goal-loop's: resolve it once from
    // the repo root and hand the same belt to the prompt rewrite and to every watcher wake.
    const workBelt = beltStepsFor(resolveProjectRoot(ctx.location.directory))

    // Sessions whose next compaction must replay a cold context: the explicit /reset-context command or the
    // `goal_reset_context` tool. The value is the handoff recap ("" for the command); the hook consumes the
    // entry exactly once and copies it into a per-session checkpoint, so an ordinary auto-compaction keeps
    // its normal summary. A Map keeps
    // concurrent sessions independent; each caller drops its own mark when compact() fails.
    const resetPending = new Map<string, string>()
    // First context request after a reset: trim checkpoint `<recent-context>` once. See registerHooks.
    const resetTrimSessions = new Set<string>()

    // ---- ports onto the OpenCode context
    const session = createSessionPorts(ctx, resetPending)
    const wiring = createRpcWiring({ ctx, log, probe })

    const harness = createHarness({
      ctx,
      log,
      lifetime,
      probe,
      nestedHeadless,
      controller: () => controller,
      background: () => background,
      emit: () => wiring.emitter,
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

    if (probe) log.warn("probe mode: goal storage is read-only (GOAL_LOOP_PROBE); restore() will not persist anything")
    const store = new GoalStore(ctx.storage, (error) => log.error("goal storage failed", { error: errorSignature(error) }), { readOnly: probe })

    const messaging = setupMessaging({
      ctx,
      log,
      probe,
      lifetime,
      // Pass the stable forwarder: RPC registers after setupMessaging, so a by-value capture of the
      // real emitter here would keep the initial no-op forever.
      emit: wiring.emitter,
      sessionModel,
      spawnEvaluator,
    })
    const { addStandby, releaseStandby, isStandby, proveStandbyScan, agentIdFor, pendingMessageWakes, deliverMessageWake, replayMessageWakes, replyViaJudge } = messaging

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
      emitTab: wiring.emitTab,
    })
    await registerToolHooks({
      ctx,
      log,
      agentIdFor,
      coordinatorBinFor,
    })
    // The compactor emits host-compaction lifecycle notices; the controller is independent.
    // The compactor is assigned before the hooks can call it, so the deferred closure is safe.
    let compactor!: AutoCompactor
    const controller: GoalController = new GoalController({
      config,
      directory: ctx.location.directory,
      commit,
      // A goal follows its session across directories; re-resolve the commit rule for the new checkout so the
      // agent's directives name the right branch and coordinator policy after a move.
      commitFor: (directory) => resolveCommitPolicy(config.commit, directory, coordinatorBinFor(directory), (error) => log.warn("coordinator config read failed; using defaults", { error: errorSignature(error) })),
      session,
      evaluator,
      background: withStandbyActivity(background, isStandby),
      store,
      probe,
      emitter: wiring.emitter,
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
      emitter: wiring.emitter,
      log,
    })

    // ---- RPC for clients (status line, dialogs, palette actions)
    await wiring.register(controller)

    const { handleBareLoop, updateTimers } = createBareLoopHandler({ ctx, config, probe, nestedHeadless, lifetime, emit: wiring.emitter, controller, queueStatus })

    // Tick failures used to vanish inside the adapter: a persistently broken heartbeat tick stalled
    // the queue loop with no trace in the plugin log. Both admission paths start through this
    // wrapper so the reporter's session is the loop owner and the line lands in the file sink too.
    const startQueueLoopWithTickReport = (input: QueueStartInput): QueueStartResult =>
      startQueueLoop({
        ...input,
        onTickError: input.onTickError ?? ((sessionID, error) => log.warn("goal queue loop tick failed", { sessionID, error: errorSignature(error) })),
      })

    await registerCommands({
      ctx,
      config,
      nestedHeadless,
      controller,
      emit: wiring.emitter,
      session,
      arm,
      resetPending,
      handleBareLoop,
      startQueueLoop: startQueueLoopWithTickReport,
      stopQueueLoop,
    })

    // Work-loop watcher: armed by a bare `work` prompt, disarmed by `stop`. Its idle probe is the
    // standby wait's composition (executing flag + host busy stamps + live shells/subagents), so a
    // wake can only land after 1 minute of complete idleness — never into an active session.
    const idleProbe = createIdleProbe({
      executing: (sessionID) => controller.isExecuting(sessionID),
      executionInFlight: (sessionID) => background.executionInFlight(sessionID),
      lastExecutionEndedAt: (sessionID) => background.lastExecutionEndedAt(sessionID),
      hostBusy: (sessionID, endedAfterMs) => hostSessionBusy(ctx, sessionID, { endedAfterMs }),
      backgroundBusy: (sessionID) => background.busy(sessionID),
      warn: (message, fields) => log.warn(message, fields),
    })
    const workWatcher = createSetupWorkWatcher({
      probe,
      // Armed state is durable (plugin storage), not instance memory: the host reloads this
      // plugin on project file changes — a work cycle ends by landing one — and an in-memory
      // arm died in that reload, before the timer could paint or the wake could fire.
      storage: ctx.storage,
      now: () => systemClock.now(),
      isIdle: idleProbe.isIdle,
      synthetic: async (input) => {
        await ctx.session.synthetic(input as Parameters<typeof ctx.session.synthetic>[0])
      },
      // The wake follows the session's live model: a model that failed under the loop is
      // replaced from the same catalog the HUD reads, and a manual switch clears its mark.
      models: {
        current: async (sessionID) => (await ctx.session.get({ sessionID })).model,
        list: async () => (await ctx.model.list()).data.map((m) => ({ providerID: m.providerID, id: m.id, status: m.status, enabled: m.enabled, tools: m.capabilities?.tools })),
        switchTo: (sessionID, model) => ctx.session.switchModel({ sessionID, model }),
      },
      // The user's curated work-loop set: auto-rotation never leaves it. Empty = whole catalog.
      workModels: config.workModels,
      notify: (sessionID, notice) => wiring.emitter.notice({ sessionID, kind: "loop", ...notice }),
      belt: workBelt,
      // Armed state is one store shared by every plugin instance, so an instance in another
      // project can wake this session; the belt must come from the session's own directory.
      beltFor: async (sessionID) => beltStepsFor(resolveProjectRoot((await ctx.session.get({ sessionID })).location.directory)),
      // Same one-shot mark+compact+failure-cleanup contract as the goal_reset_context tool.
      // Do NOT pass {cold:true}: that would overwrite the mark with "".
      resetContext: async (sessionID, recap) => {
        resetPending.set(sessionID, recap)
        try {
          await session.compact(sessionID)
        } catch (error) {
          resetPending.delete(sessionID)
          throw error
        }
      },
      log,
    })
    // The TUI idle timer reads this over RPC: watcher state plus the probe's current blocker.
    wiring.setWorkStatus((sessionID) => {
      const snapshot = workWatcher.snapshot(sessionID)
      return snapshot ? { ...snapshot, blocker: idleProbe.blockerOf(sessionID) } : undefined
    })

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
        idleProbe.forget(sessionID)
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
      belt: workBelt,
      // The manual `work` recap follows the session's own directory like the watcher wake does:
      // a session moved across checkouts must name its current project's belt, not this
      // instance's. A failed read falls back to the instance belt inside the directive.
      beltFor: async (sessionID) => beltStepsFor(resolveProjectRoot((await ctx.session.get({ sessionID })).location.directory)),
      log,
    })

    const standbyWatcher = startStandbyWatcher({
      ctx,
      log,
      probe,
      lifetime: lifetime.signal,
      coordinatorStatePath,
      // Standby fallback is the plugin checkout's own copy, never another repo's project bin:
      // the state-owning repo's seeded bin still wins per tick inside the watcher.
      coordinatorBin: pluginCoordinatorBin,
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
          void workWatcher.tick().catch((error) => log.warn("goal work-loop watcher failed", { error: errorSignature(error) }))
        }, WORK_WATCHER_TICK_MS)
    ;(workWatcherTimer as { unref?: () => void } | undefined)?.unref?.()

    startEventPump({
      ctx, log, probe, lifetime, controller, background, compactor,
      onSessionReport: (sessionID, text) => workWatcher.noteReport(sessionID, text),
      onSessionActive: (sessionID) => workWatcher.noteActive(sessionID),
      // Work-loop model health: a failed wake turn and a model switch both reach the watcher,
      // so it can rotate away from a dead model and never override a manual selection.
      onSessionFailure: (sessionID, error) => workWatcher.noteFailure(sessionID, error),
      onSessionModelSelected: (sessionID, model) => workWatcher.noteModelSelected(sessionID, model),
      // These session-keyed maps otherwise keep an entry for every session that ever existed;
      // a deleted session's dedupe keys, pending wake retry, reset marks and idle blocker can
      // never be read again.
      onSessionDeleted: (sessionID) => {
        // A deleted session can never wake: drop its work-loop arm and persisted record.
        workWatcher.stop(sessionID)
        seenBackgroundResults.delete(sessionID)
        resetPending.delete(sessionID)
        resetTrimSessions.delete(sessionID)
        idleProbe.forget(sessionID)
        for (const [address, pending] of pendingMessageWakes) {
          if (address === sessionID || pending.sessionID === sessionID) pendingMessageWakes.delete(address)
        }
      },
    })

    // Restore is started without blocking setup, but teardown must wait for it: otherwise it can adopt
    // goals and commit through a controller that dispose() has already invalidated and flushed.
    const restoring = controller.restore({ resume: !probe }).catch((error) => log.error("goal restore failed", { error: errorSignature(error) }))
    const restoringMessages = replayMessageWakes().catch((error) => log.warn("goal message wake restore failed", { error: errorSignature(error) }))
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

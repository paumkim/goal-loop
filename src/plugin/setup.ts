/**
 * Composition root for the server plugin: setup() wiring plus the small helpers it owns.
 * The concern modules (commands, hooks) are imported directly so there is no cycle through the facade.
 */
import { access } from "node:fs/promises"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin"
import { registerHooks } from "./host-hooks.ts"
import { createRpcWiring, createSessionPorts } from "./host-adapters.ts"
import { ensureStartupScaffold, hasJq, pluginRootFromMeta, resolveCoordinatorBin } from "../core/foundation/bootstrap.ts"
import { finishBootstrapCommit } from "../core/foundation/bootstrap-commit.ts"
import { ensureWorkspaceGeneration } from "../core/foundation/workspace-template.ts"
import { isNestedHeadless, resolveConfig } from "../core/foundation/config.ts"
import { coordinatorRoot, findRepository, resolveCommitPolicy, resolveProjectRoot } from "../core/coordinator/git.ts"
import { parseBool } from "../core/parse.ts"
import { errorSignature } from "../core/errors/index.ts"
import { commitRequired } from "../core/foundation/types.ts"
import { BackgroundTracker } from "../runtime/background.ts"
import { AutoCompactor } from "../runtime/compactor.ts"
import { systemClock, type Logger, type StoragePort } from "../runtime/ports.ts"
import { readRunState } from "../runtime/run-state.ts"
import { createResearchModeStore } from "../runtime/research-mode.ts"
import { fileResearchFinding, RESEARCH_FINDING_PREFIX } from "../runtime/research-backlog.ts"
import { withFileSink } from "../core/telemetry/file-log.ts"
import { consumeIssueLogs, readIssueDigest, recordToolError, removeIssueLog, withIssueRecorder } from "../core/telemetry/issue-log.ts"
import { isNotFoundError } from "../core/provider/classify.ts"
import { RECAP_MAX_CHARS, RECAP_MAX_LINES } from "../core/foundation/reset-recap.ts"
import { handoffPathForSession, removeSessionHandoff } from "./goal-loop/work-directive.ts"
import { createFirstWorkBootstrapTracker } from "./goal-loop/work-bootstrap.ts"
import { legacyAutomationApi, stopWorkSession } from "./goal-loop/work-stop.ts"
import { RECORD_PREFIX } from "./goal-loop/work-record.ts"
import { WORK_STOP_HINT_PREFIX, WORK_STOP_PREFIX } from "./goal-loop/work-watcher-intent.ts"
import { WORK_WATCHER_TICK_MS } from "./goal-loop/work-watcher.ts"
import { createSetupWorkWatcher } from "./goal-loop/work-watcher-setup.ts"
import { createIdleProbe } from "./goal-loop/idle-probe.ts"
import { maintainFlow } from "./goal-loop/flows/maintain/index.ts"
import { resolveWorkFlowForProject } from "./goal-loop/work-flow-resolve.ts"
import type { WorkFlow } from "./goal-loop/work-flow.ts"
import { registerCommands } from "./commands.ts"
import { registerSandboxGuard } from "./hooks/sandbox-guard.ts"
import { hostSessionBusy, registerTools, setupMessaging, startEventPump, startStandbyWatcher } from "./hooks/index.ts"
import { createProviderBaseURLResolver } from "./goal-loop/api-directive.ts"
import { createLiveTab } from "./goal-loop/live-tab.ts"
import { deriveTabTitle } from "../core/parse.ts"
import { registerApiTool } from "./goal-loop/api-tool.ts"
import { createProviderKeyStore, defaultProviderKeysDir } from "../runtime/provider-keys.ts"
import { createUsageTracker, usageHtmlIgnoreCovered, usageTrackingIgnoreCovered } from "./usage-tracker.ts"
import { protectedRootBlocked } from "../core/foundation/protected-root.ts"
import { createSecurityPreflight } from "./goal-loop/security-preflight.ts"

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
 * The numbers live in `src/core/foundation/reset-recap.ts` so this facade and `/reset-context` share one bound.
 */
export { RECAP_MAX_CHARS, RECAP_MAX_LINES }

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

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    // Run state is read before anything registers: a stopped goal-loop leaves the host exactly as it
    // found it (no tools, hooks, scaffold, watchers or RPC). `goal-loop start` reverses it.
    const projectRoot = resolveProjectRoot(ctx.location.directory)
    // Env flag: `1/true/yes/on` (case-insensitive) enables; anything else is off.
    // Probe mode makes plugin storage read-only. Garbage values fall back to off (preserved
    // behavior) but leave a trace; blank reads as unset, silently.
    const probeRaw = process.env.GOAL_LOOP_PROBE
    const probeParsed = parseBool(probeRaw)
    const probe = probeParsed === true
    const fileLog = withFileSink(createLogger(), process.env.GOAL_LOOP_LOG_FILE)
    // Every non-probe project records warn/error lines in its issue log, so the work-loop wake
    // can take them up; probe mode and protected roots stay read-only.
    const recordIssues = !probe && protectedRootBlocked(projectRoot) === undefined
    const log = recordIssues ? withIssueRecorder(fileLog, projectRoot) : fileLog
    const runState = readRunState(process.env, projectRoot)
    if (runState.stopped) {
      log.info("goal-loop is stopped; skipping setup", { markers: runState.markers })
      return
    }
    const config = resolveConfig(ctx.options, process.env, (error) => log.warn("goal config has invalid shape; using defaults", { error: errorSignature(error) }))
    const lifetime = new AbortController()
    if (probeRaw !== undefined && probeRaw.trim() !== "" && probeParsed === undefined) log.warn("GOAL_LOOP_PROBE has unrecognized value; probe mode stays off", { value: probeRaw })
    // Nested headless children are workers: they share the owner's directory and plugin storage, so the
    // work trigger must not arm a watcher on their behalf.
    const nestedHeadless = isNestedHeadless(process.env)
    // Session-scoped encrypted provider keys live outside plugin storage so a reload keeps them.
    // Probe mode only strips/refuses directives; the directory stays untouched until a real write.
    const providerKeys = createProviderKeyStore({ rootDir: defaultProviderKeysDir(process.env) })
    const resolveProviderBaseURL = createProviderBaseURLResolver(ctx)

    // Startup scaffold: provision an idempotent, ready-to-use workflow on bootstrap (git repos get
    // coordinator/workplace layout, runtime dirs, workflow docs/templates, and gitignore rules;
    // a folder with no repository is git-initialized by default, unless GOAL_LOOP_NO_GIT_INIT
    // keeps runtime-only setup). Never overwrites user content.
    // Probe mode passes readOnly: a read-only instance seeds nothing into the project it inspects.
    let pluginRoot: string | undefined
    let coordinatorStatePath: string | undefined
    let usageTracking: ReturnType<typeof createUsageTracker> | undefined
    const firstWorkBootstrap = createFirstWorkBootstrapTracker()
    try {
      pluginRoot = pluginRootFromMeta(import.meta.dir)
      const repository = findRepository(ctx.location.directory)
      // The coordinator CLI anchors state at the main checkout (`git worktree list` first entry), not at the
      // current worktree. A session moved into wt/<slug> must read the same live state file the CLI writes,
      // or its standby record never sees its own submitted lease reach the FIFO head.
      if (repository) coordinatorStatePath = join(coordinatorRoot(repository), ".goal-loop/coordinator/state.json")
      // projectRoot anchors the scaffold at the git root: launching from a subfolder (e.g. docs/) must
      // not create .goal-loop there. resolveProjectRoot returns the repo root for a subfolder and the
      // directory itself outside a repo, so the startup scaffold anchors there before git initialization.
      const startup = ensureStartupScaffold({ projectRoot, pluginRoot, readOnly: probe })
      if (!probe && !protectedRootBlocked(projectRoot)) {
        // Project-specific half of the workspace: an optional layout template plus the
        // commit-safety gitignore rules and an unborn-HEAD note. Best effort like the scaffold.
        const workspace = ensureWorkspaceGeneration(projectRoot, pluginRoot)
        startup.created.push(...workspace.created)
        startup.existing.push(...workspace.existing)
        startup.notes.push(...workspace.notes)
        // The workspace template and project gitignore rules land after the scaffold's
        // own bootstrap commit: finish it again on the repository this load created, so
        // the coordinator's main checkout is tracked-clean on the integration branch.
        if (!repository) startup.notes.push(...finishBootstrapCommit(projectRoot).notes)
      }
      if (!probe) {
        if (protectedRootBlocked(projectRoot)) {
          log.warn("usage tracking disabled: protected repository root")
        } else if (!usageTrackingIgnoreCovered(projectRoot)) {
          log.warn("usage tracking disabled: .gitignore does not cover the usage tracking files")
        } else {
          const htmlIgnoreCovered = usageHtmlIgnoreCovered(projectRoot)
          if (!htmlIgnoreCovered) log.warn("usage HTML report disabled: .gitignore does not cover the HTML report files")
          try {
            usageTracking = createUsageTracker({ projectRoot, probe, log, htmlIgnoreCovered })
            usageTracking.initialize()
            try {
              await usageTracking.flush()
            } catch (error) {
              log.warn("repo usage HTML report failed", { error: errorSignature(error) })
            }
          } catch (error) {
            usageTracking = undefined
            log.warn("usage tracking initialization failed", { error: errorSignature(error) })
          }
        }
      }
      // A project this load just scaffolded gets the first-work bootstrap line on its first manual
      // `work` (see ./goal-loop/work-bootstrap.ts); already-scaffolded projects are never marked.
      if (startup.created.length > 0) firstWorkBootstrap.markBootstrapped(projectRoot)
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
    log.info("commit rule", { required: commitRequired(commit), branch: commit.branch, state: commit.state, reason: commit.reason })
    // The empty-belt rotation is the project's own checks, not goal-loop's: resolve it once from
    // the repo root and hand the same belt to the prompt rewrite and to every watcher wake.
    const workBelt = maintainFlow.beltStepsFor(resolveProjectRoot(ctx.location.directory))

    // Flow + belt resolved per session from its own project directory, never pinned to this
    // instance: a session moved across checkouts, or a project that selects a different flow
    // in its coordinator config, names its own flow and belt at trigger/wake time. The belt
    // comes from the resolved flow, so a pentest session rotates pentest checks proved
    // present at its target; a failed session read falls back inside the chassis.
    const flowFor = async (sessionID: string): Promise<WorkFlow> =>
      resolveWorkFlowForProject(resolveProjectRoot((await ctx.session.get({ sessionID })).location.directory))
    const projectRootFor = async (sessionID: string): Promise<string | undefined> => {
      try {
        return resolveProjectRoot((await ctx.session.get({ sessionID })).location.directory)
      } catch {
        return undefined
      }
    }
    const beltFor = async (sessionID: string, flow?: WorkFlow) => {
      const directory = resolveProjectRoot((await ctx.session.get({ sessionID })).location.directory)
      // The caller supplies the already-resolved flow, including a runtime maintain fallback;
      // use it instead of observing a potentially different config on a second read.
      return (flow ?? resolveWorkFlowForProject(directory)).beltStepsFor(directory)
    }

    // Handoff presence resolved once for both checkpoint builders (the manual `work` rewrite
    // and every watcher wake), so their recap states none/pending instead of sending the agent
    // to look. A session read failure stays unknown (undefined) — the recap then keeps its
    // lookup instruction rather than falsely claiming none; only a proven-absent note is false.
    const sessionProjectRoot = (sessionID: string): Promise<string | undefined> =>
      ctx.session.get({ sessionID }).then((session) => resolveProjectRoot(session.location.directory), () => undefined)
    const handoffPendingFor = async (sessionID: string): Promise<boolean | undefined> => {
      const directory = await sessionProjectRoot(sessionID)
      if (directory === undefined) return undefined
      try {
        await access(join(directory, handoffPathForSession(sessionID)))
        return true
      } catch (error) {
        return isNotFoundError(error) ? false : undefined
      }
    }
    // Recorded tool errors and plugin warnings/errors for the session's project: the watcher wake
    // appends the bounded digest and consumes the logs only after a successful send.
    const issuesFor = async (sessionID: string): Promise<string | undefined> => {
      const directory = await sessionProjectRoot(sessionID)
      if (directory === undefined) return undefined
      return readIssueDigest(directory, sessionID)
    }
    const consumeIssues = async (sessionID: string): Promise<void> => {
      const directory = await sessionProjectRoot(sessionID)
      if (directory !== undefined) consumeIssueLogs(directory, sessionID)
    }

    // Sessions whose next compaction must replay a cold context: the explicit /reset-context command or the
    // `goal_reset_context` tool. The value is the handoff recap ("" for the command); the hook consumes the
    // entry exactly once and copies it into a per-session checkpoint, so an ordinary auto-compaction keeps
    // its normal summary. A Map keeps concurrent sessions independent; each caller drops its own mark when
    // compact() fails.
    const resetPending = new Map<string, string>()
    // First context request after a reset: trim checkpoint `<recent-context>` once. See registerHooks.
    const resetTrimSessions = new Set<string>()

    // ---- ports onto the OpenCode context
    const session = createSessionPorts(ctx)
    const researchMode = createResearchModeStore(probe ? undefined : ctx.storage)
    const wiring = createRpcWiring({ ctx, log })
    // The manual `@tab` trigger's starter, shared by the prompt hook and the `newTab` RPC: a new
    // top-level tab inheriting the calling session's model and directory, first prompt queued.
    const startLiveTab = (input: { readonly sessionID: string; readonly title: string; readonly prompt: string }) =>
      createLiveTab({ ctx, log, emitTab: wiring.emitTab, source: "@tab directive" }, { callerSessionID: input.sessionID, title: input.title, prompt: input.prompt })
    const background = new BackgroundTracker({
      parentOf: async (sessionID) => (await ctx.session.get({ sessionID })).parentID,
      log,
      now: () => systemClock.now(),
    })

    if (probe) log.warn("probe mode: goal storage is read-only (GOAL_LOOP_PROBE); restore() will not persist anything")
    const messaging = setupMessaging({ ctx, log, probe })
    const { addStandby, releaseStandby, proveStandbyScan, agentIdFor, pendingMessageWakes, deliverMessageWake, replayMessageWakes } = messaging

    await registerTools({
      ctx,
      log,
      probe,
      coordinatorStatePath,
      session,
      messaging: messaging.messaging,
      agentIdFor,
      deliverMessageWake,
      pendingMessageWakes,
      resetPending,
      emitTab: wiring.emitTab,
    })
    await registerApiTool({
      ctx,
      log,
      probe,
      providerKeys,
      resolveProviderBaseURL,
    })
    // The compactor emits host-compaction lifecycle notices.
    const compactor = new AutoCompactor({ emitter: wiring.emitter, log })

    // ---- RPC wiring for clients
    await wiring.register()
    // The TUI's `@tab` intercept calls this instead of submitting a prompt, so the task never
    // becomes a model turn in the calling session; the created tab opens unfocused via `tab`.
    wiring.setNewTab(async (sessionID, prompt) => {
      if (probe) throw new Error("@tab is unavailable in probe (read-only) mode")
      const created = await createLiveTab(
        { ctx, log, emitTab: wiring.emitTab, source: "tab RPC" },
        { callerSessionID: sessionID, title: deriveTabTitle(prompt), prompt },
      )
      return { tabID: created.id, title: created.title }
    })

    await registerCommands({
      ctx,
      emit: wiring.emitter,
      session,
      resetPending,
    })

    // Work-loop watcher: armed by a bare `work` prompt, disarmed by `stop`. Its idle probe is the
    // standby wait's composition (host busy stamps + live shells/subagents), so a wake can only land
    // after 1 minute of complete idleness — never into an active session.
    const idleProbe = createIdleProbe({
      executionInFlight: (sessionID) => background.executionInFlight(sessionID),
      lastExecutionEndedAt: (sessionID) => background.lastExecutionEndedAt(sessionID),
      hostBusy: (sessionID, endedAfterMs) => hostSessionBusy(ctx, sessionID, { endedAfterMs }),
      backgroundBusy: (sessionID) => background.busy(sessionID),
      warn: (message, fields) => log.warn(message, fields),
    })
    let workWatcherHydrated = false
    const workWatcherScanFailures = new Set<string>()
    const workWatcherPrefixes = new Set([RECORD_PREFIX, WORK_STOP_PREFIX, WORK_STOP_HINT_PREFIX])
    const watcherStorage: StoragePort = {
      ...ctx.storage,
      scan: async (options) => {
        try {
          const page = await ctx.storage.scan(options)
          if (workWatcherPrefixes.has(options.prefix)) workWatcherScanFailures.delete(options.prefix)
          return page
        } catch (error) {
          if (workWatcherPrefixes.has(options.prefix)) workWatcherScanFailures.add(options.prefix)
          throw error
        }
      },
    }
    const workWatcher = createSetupWorkWatcher({
      probe,
      // Armed state is durable (plugin storage), not instance memory: the host reloads this
      // plugin on project file changes — a work cycle ends by landing one — and an in-memory
      // arm died in that reload, before the timer could paint or the wake could fire.
      storage: watcherStorage,
      now: () => systemClock.now(),
      isIdle: idleProbe.isIdle,
      // Waiting on a peer's merge parks the loop (no idle wake, no countdown) instead of
      // burning a turn a minute; the peer's heartbeat decides when the park lifts.
      coordinatorStatePath,
      synthetic: async (input) => {
        await ctx.session.synthetic(input as Parameters<typeof ctx.session.synthetic>[0])
      },
      clearResearchMode: researchMode.deactivate,
      // The wake follows the session's live model: a model that failed under the loop is
      // replaced from the same catalog the stripe reads, and a manual switch clears its mark.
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
      // project can wake this session; flow and belt must come from the session's own
      // directory, re-resolved at each wake like the belt always was.
      beltFor,
      flowFor,
      handoffPendingFor,
      issuesFor,
      consumeIssues,
      // Same one-shot mark+compact+failure-cleanup contract as the goal_reset_context tool.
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
    // createSetupWorkWatcher already started this scan; hydrate() shares that promise. While it is
    // pending, REA hooks use a tri-state arm read so a restored arm cannot look unarmed and fail open.
    const workWatcherHydration = workWatcher.hydrate()
    void workWatcherHydration.then(
      () => { workWatcherHydrated = true },
      () => { workWatcherHydrated = true },
    )
    // The TUI idle timer reads this over RPC: watcher state plus the probe's current blocker.
    wiring.setWorkStatus((sessionID) => {
      const snapshot = workWatcher.snapshot(sessionID)
      if (!snapshot) return undefined
      // Omitted when clean, not set to undefined: the RPC output schema rejects an explicit undefined.
      const blocker = idleProbe.blockerOf(sessionID)
      return blocker === undefined ? snapshot : { ...snapshot, blocker }
    })
    // The TUI's bare `stop` control word calls this instead of submitting a prompt: disarm now,
    // then best-effort cleanup of leftovers the old agent-mediated stop used to perform.
    const automations = legacyAutomationApi(ctx.experimental)
    let cleanupHookSessions: (sessionID?: string) => void = () => {}
    wiring.setWorkStop(async (sessionID) => {
      try {
        return await stopWorkSession(
          {
            watcher: workWatcher,
            forgetProbe: (id) => idleProbe.forget(id),
            projectDirectory: async (id) =>
              resolveProjectRoot((await ctx.session.get({ sessionID: id })).location.directory),
            ...(automations ? { automations } : {}),
            removeHandoff: removeSessionHandoff,
            log,
          },
          sessionID,
        )
      } finally {
        cleanupHookSessions(sessionID)
      }
    })

    const securityPreflight = createSecurityPreflight()
    cleanupHookSessions = await registerHooks({
      ctx,
      commit,
      nestedHeadless,
      messaging: messaging.messaging,
      background,
      agentIdFor,
      resetPending,
      resetTrimSessions,
      coldReplay: COLD_REPLAY,
      belt: workBelt,
      // The manual `work` recap follows the session's own directory like the watcher wake does:
      // a session moved across checkouts must name its current project's belt, not this
      // instance's. A failed read falls back to the instance belt inside the directive.
      beltFor,
      // The flow plug is resolved per session at the genuine `work` trigger: the rewrite is
      // built through this socket only, with the session project's own selection.
      flowFor,
      isWorkArmed: (sessionID) => !workWatcherHydrated || workWatcherScanFailures.size > 0 ? "pending" : workWatcher.isArmed(sessionID),
      projectRootFor,
      securityPreflight,
      // A watcher runtime fallback (REA blocked → maintain) must lift the REA sandbox for its
      // cycle; the config still names REA, so the hooks ask the watcher instead of re-reading it.
      reaFallbackFor: (sessionID) => workWatcher.flowFallbackActive(sessionID),
      researchMode,
      providerKeys,
      resolveProviderBaseURL,
      probe,
      startLiveTab,
      handoffPendingFor,
      ...(recordIssues ? {
        recordToolError: async (sessionID: string, tool: string, error: unknown) => {
          const directory = await projectRootFor(sessionID).catch(() => undefined) ?? projectRoot
          recordToolError(directory, sessionID, tool, error)
        },
      } : {}),
      // The first manual `work` in a project this load scaffolded consumes its bootstrap mark
      // (see ./goal-loop/work-bootstrap.ts); a failed session read keeps the plain recap.
      firstWorkFor: async (sessionID) => firstWorkBootstrap.take(resolveProjectRoot((await ctx.session.get({ sessionID })).location.directory)),
      onWorkStart: (sessionID, metadata) => {
        workWatcher.arm(sessionID, metadata)
        log.info("goal work-loop armed", { sessionID })
      },
      log,
    })

    // The filesystem sandbox rides its own execute.before hook: policy from options, the
    // per-session override from session metadata (`/sandbox` writes it), and a toast on denial.
    const sandboxGuard = await registerSandboxGuard(ctx.tool, {
      policy: config.sandbox,
      sessionInfo: async (sessionID) => {
        const session = await ctx.session.get({ sessionID })
        return { directory: session.location.directory, model: session.model, metadata: session.metadata }
      },
      onDenied: ({ sessionID, tool, target, roots }) =>
        wiring.emitter.notice({
          sessionID,
          kind: "error",
          level: "warning",
          title: "goal-loop sandbox",
          message: `${tool} blocked: ${target} is outside ${roots.join(", ")}`,
        }),
      log,
    }).catch((error) => {
      log.warn("sandbox guard registration failed", { error: errorSignature(error) })
      return undefined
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
      messaging: messaging.messaging,
      // Live shells and real subagents are what make the session busy.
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
      ctx, log, probe, lifetime, background, compactor, researchMode,
      onEvent: (event) => usageTracking?.handleEvent(event) ?? Promise.resolve(),
      onSessionReport: (sessionID, text, turnKey) => workWatcher.noteReport(sessionID, text, turnKey),
      onResearchReport: async (sessionID, text, generation) => {
        if (!text.includes(RESEARCH_FINDING_PREFIX)) return
        const root = await projectRootFor(sessionID)
        if (!root) throw new Error("research backlog project root unavailable")
        if (await researchMode.mode(sessionID) !== "research-first") {
          throw new Error("research mode changed during finding capture")
        }
        if (generation !== undefined && researchMode.generation(sessionID) !== generation) {
          throw new Error("research mode changed during finding capture")
        }
        const outcome = fileResearchFinding(root, text)
        log.info("goal research finding filed", { sessionID, ...outcome })
      },
      onSessionActive: (sessionID) => workWatcher.noteActive(sessionID),
      // Work-loop model health: a failed wake turn and a model switch both reach the watcher,
      // so it can rotate away from a dead model and never override a manual selection.
      onSessionFailure: (sessionID, error) => workWatcher.noteFailure(sessionID, error),
      onSessionModelSelected: (sessionID, model, previous) => workWatcher.noteModelSelected(sessionID, model, previous),
      // These session-keyed maps otherwise keep an entry for every session that ever existed;
      // a deleted session's dedupe keys, pending wake retry, reset marks and idle blocker can
      // never be read again.
      onSessionDeleted: (sessionID) => {
        // A deleted session can never wake: drop its work-loop arm and persisted record.
        void workWatcher.stop(sessionID).catch((error) => log.warn("goal work-loop delete cleanup failed", { sessionID, error: errorSignature(error) }))
        cleanupHookSessions(sessionID)
        resetPending.delete(sessionID)
        resetTrimSessions.delete(sessionID)
        idleProbe.forget(sessionID)
        void sessionProjectRoot(sessionID).then((directory) => {
          if (directory !== undefined) removeIssueLog(directory, sessionID)
        })
        void providerKeys.removeSession(sessionID).catch((error) => log.warn("goal API credential delete cleanup failed", { sessionID, error: errorSignature(error) }))
        for (const [address, pending] of pendingMessageWakes) {
          if (address === sessionID || pending.sessionID === sessionID) pendingMessageWakes.delete(address)
        }
      },
    })

    const restoringMessages = replayMessageWakes().catch((error) => log.warn("goal message wake restore failed", { error: errorSignature(error) }))
    log.info("ready", { workModels: config.workModels.length })

    return async () => {
      cleanupHookSessions()
      await sandboxGuard?.dispose()
      lifetime.abort()
      clearInterval(standbyWatcher)
      if (workWatcherTimer) clearInterval(workWatcherTimer)
      await usageTracking?.flush()
      await restoringMessages
    }
  },
})

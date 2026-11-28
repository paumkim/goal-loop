/**
 * goal-loop: `/goal <condition>` and `/goal-loop <objective>` for OpenCode v2.
 *
 * Sets a completion condition for the session; after every turn an evaluator checks it against the conversation
 * and, until it holds, the plugin starts the next turn itself. `/goal-loop` layers a continuous improvement
 * loop on the same machinery: once the evaluator says `met`, the achieved iteration is summarized and the next,
 * harder goal is armed automatically until the loop is cleared, capped, or the evaluator finds nothing left.
 * Mirrors Claude Code's /goal (status, clear aliases, met / not met / impossible verdicts, stall guard, retries,
 * background-work check-ins, restore on restart).
 */
import { join } from "node:path"
import { abortableSleep } from "./core/abort-sleep.ts"
import { estimateContextTokens } from "./core/context-size.ts"
import { Plugin, type Agent } from "@opencode/plugin"
import { createHarness, evaluatorChildBySession, plannerChildByEvaluator } from "./harness.ts"
import { registerHooks } from "./hooks.ts"
import { ensureStartupScaffold, hasJq, pluginRootFromMeta, resolveCoordinatorBin } from "./core/bootstrap.ts"
import { registerSessionOnLease } from "./core/coordinator-identity.ts"
import { isNestedHeadless, resolveConfig } from "./core/config.ts"
import {
  claimedSlugFromClaimOutput,
  isMergeTurn,
  isStandbyRecord,
  readCoordinatorState,
  STANDBY_PREFIX,
  standbyKey,
  standbySessionFromKey,
  standbySlugFromKey,
  standbySlugFromSubmitOutput,
  withStandbyActivity,
  type StandbyRecord,
} from "./core/coordinator-wait.ts"
import { EVALUATOR_AGENT_ID, EVALUATOR_SYSTEM_PROMPT } from "./core/evaluator-agent.ts"
import { coordinatorRoot, findRepository, resolveCommitPolicy, resolveProjectRoot } from "./core/git.ts"
import { parseBool, parseGoalCommand } from "./core/parse.ts"
import { judgeMessageRequest, mergeTurnWakeText, MESSAGE_WAKE_TEXT } from "./core/prompts.ts"
import { classifyJudgeText } from "./core/judge-dispatch.ts"
import { PLANNER_AGENT_ID, PLANNER_AGENT_TITLE, PLANNER_SYSTEM_PROMPT } from "./core/planner.ts"
import { renderTranscript } from "./core/transcript.ts"
import type { UsageSnapshot } from "./core/types.ts"
import { createRpcHandlers } from "./rpc-handlers.ts"
import { GoalRpc } from "./rpc.ts"
import { BackgroundTracker, headlessToolSignal, type HeadlessToolEvent } from "./runtime/background.ts"
import { AutoCompactor } from "./runtime/compactor.ts"
import { GoalController } from "./runtime/controller.ts"
import { Evaluator } from "./runtime/evaluator.ts"
import { createGoalMirror } from "./core/mirror.ts"
import { createRouter, type ServerEvent } from "./runtime/events.ts"
import { systemClock, type EmitterPort, type Logger, type SessionPort } from "./runtime/ports.ts"
import { GoalStore } from "./runtime/store.ts"
import { AgentMessaging, MESSAGE_PREFIX } from "./runtime/messaging.ts"
import { extractSessionReportText, loadSessionReports, renderSessionReports, saveSessionReport } from "./session-reports.ts"
import { withFileSink } from "./core/file-log.ts"
// Shared plain-language error formatter (the filename is historical: it was born in the TUI).
import { userFacingError } from "./tui-error.ts"
import { update as cliUpdate } from "../bin/goal-loop.mjs"

const PLUGIN_ID = "goal-loop"

/** The host brands display names; both names below are fixed plugin literals, not user input. */
const asAgentName = (name: string) => name as Agent.Info["name"]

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
 * points, like the condition-length gate in the parser.
 */
export const RECAP_MAX_LINES = 10
export const RECAP_MAX_CHARS = 600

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

const DESCRIPTION = "keep working until a condition is met"
const LOOP_DESCRIPTION = "keep working toward an objective; bare /goal-loop checks for plugin updates; each achieved goal arms an improved one"

function createLogger(): Logger {
  const tag = `[${PLUGIN_ID}]`
  const extra = (value?: Record<string, unknown>) => (value ? [value] : [])
  return {
    info: (message, value) => console.info(tag, message, ...extra(value)),
    warn: (message, value) => console.warn(tag, message, ...extra(value)),
    error: (message, value) => console.error(tag, message, ...extra(value)),
    debug: (message, value) => console.debug(tag, message, ...extra(value)),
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
      // One streaming decoder so a multi-byte sequence split across chunks is not corrupted.
      const decoder = new TextDecoder()
      const append = (chunk: Uint8Array) => {
        output = (output + decoder.decode(chunk, { stream: true })).slice(-MAX)
      }
      const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = []
      // Both streams are drained concurrently: an unread pipe fills the OS buffer and blocks the child.
      const read = async (stream: typeof child.stdout) => {
        if (!stream) return
        const reader = stream.getReader()
        readers.push(reader)
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) append(value)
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
      const timer = setTimeout(() => {
        timedOut = true
        killTree()
      }, timeoutMs)
      const onAbort = () => killTree()
      // Only arm on a live signal: an already-aborted signal never fires its listener, so a cancel that landed
      // between the controller's signal and this spawn would otherwise have run the command to completion.
      if (signal.aborted) onAbort()
      else signal.addEventListener("abort", onAbort, { once: true })
      try {
        const [code] = await Promise.all([child.exited, read(child.stdout), read(child.stderr)])
        return { code, output, timedOut }
      } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", onAbort)
      }
    },
  }
}

/**
 * Return a planner scope only when it was distilled for the condition being judged.
 *
 * A goal can be armed without a fresh plan (planner quota/timeout, /goal clear followed by /goal, a raw
 * /goal-loop directive). The previous goal's scope must not leak into the new goal's evaluation request,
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
    const config = resolveConfig(ctx.options, process.env)
    const log = withFileSink(createLogger(), process.env.OPENCODE_GOAL_LOG_FILE)
    const lifetime = new AbortController()
    // Env flag: `1/true/yes/on` (case-insensitive) enables; anything else is off.
    // Probe mode makes plugin storage read-only.
    const probe = parseBool(process.env.OPENCODE_GOAL_PROBE) === true
    // Nested headless children are workers of a live goal owner. They share its directory and plugin
    // storage, so arming a goal there would start a second evaluator on the same work with a different
    // judge prefix and digest. The owner's live TUI judge stays the only verdict authority.
    const nestedHeadless = isNestedHeadless(process.env)

    // Ship the evaluator as a first-class agent type, not just a rubric sent to `general`. `AgentEditor.update`
    // creates the agent when absent (host agent.ts contract), so registering here is idempotent across reloads.
    // `mode: "subagent"` keeps it out of the primary picker; deny-all makes tools impossible even before the
    // generate hook strips them. The visible title and system prompt are what make a verdict look like a real
    // delegated task in the terminal.
    await ctx.agent.transform((editor) => {
      editor.update(EVALUATOR_AGENT_ID, (agent) => {
        agent.name = asAgentName("Evaluator")
        agent.description = "Judges whether the armed /goal condition holds from visible evidence; replies with one verdict object."
        agent.mode = "subagent"
        agent.hidden = false
        agent.color = "#A78BFA"
        agent.system = EVALUATOR_SYSTEM_PROMPT
        agent.permissions = [{ action: "*", resource: "*", effect: "deny" }] as typeof agent.permissions
      })
      // Arm-time planner: one short child that turns a raw pasted /goal body into a concise, self-contained
      // condition. Deny-all and hidden — it never shows in the primary picker and needs no tools.
      editor.update(PLANNER_AGENT_ID, (agent) => {
        agent.name = asAgentName(PLANNER_AGENT_TITLE)
        agent.description = "Distills a raw /goal request into one concise condition before the goal is armed."
        agent.mode = "subagent"
        agent.hidden = true
        agent.system = PLANNER_SYSTEM_PROMPT
        agent.permissions = [{ action: "*", resource: "*", effect: "deny" }] as typeof agent.permissions
      })
    })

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
      if (repository) coordinatorStatePath = join(coordinatorRoot(repository), ".term/coordinator/state.json")
      // Anchor the scaffold at the git root: launching from a subfolder (e.g. docs/) must not create
      // .term in that subfolder. resolveProjectRoot returns the repo root for a subfolder and the
      // directory itself outside a repo, so the runtime-only path still applies there.
      const projectRoot = resolveProjectRoot(ctx.location.directory)
      const startup = ensureStartupScaffold({ projectRoot, learningPath: config.learning.path })
      if (startup.created.length > 0 || startup.notes.length > 0) {
        log.info("startup scaffold", { created: startup.created, existing: startup.existing, notes: startup.notes })
      } else {
        log.info("startup scaffold", { created: [], existing: startup.existing.length, notes: startup.notes })
      }
      if (repository) {
        coordinatorBin = resolveCoordinatorBin(pluginRoot, coordinatorRoot(repository))
        if (config.commit.enabled && config.commit.coordinator !== false && !hasJq()) {
          log.warn("jq not found; coordinator state requires jq")
        }
      }
    } catch (error) {
      log.warn("startup scaffold failed", { error: String(error) })
    }
    const commit = resolveCommitPolicy(config.commit, ctx.location.directory, coordinatorBin)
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
        // A cold compact is a loop-boundary version bump: mark the session so the compaction hook installs
        // COLD_REPLAY instead of a generated summary. On failure drop the mark so a later ordinary compaction
        // keeps its normal summary. Ordinary auto-compaction never passes `cold`.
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
      config,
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
    const { evaluatorChildren, plannerChildren, seenBackgroundResults, isPluginReport, isInjectedPrompt, spawnEvaluator, evaluatorContext, nativeVerdict, sessionModel, arm } = harness

    const evaluator = new Evaluator(
      {
        nativeVerdict,
        // Loop steps reuse the same evaluator subagent child. Its own context has no parent conversation, so embed
        // the parent digest in the prompt (the rubric says "conversation above"). Every judge path clears the gate.
        sessionGenerate: async (sessionID, prompt, signal) => {
          const model = await sessionModel(sessionID, signal)
          if (!model) throw new Error("inherited evaluator model unavailable: session has no active model")
          const transcript = renderTranscript(await evaluatorContext(sessionID, signal), { maxChars: config.evaluator.maxTranscriptChars })
          const { text } = await spawnEvaluator(
            sessionID,
            model,
            `<conversation>\n${transcript}\n</conversation>\n\n${prompt}`,
            signal,
          )
          return text
        },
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
    })

    // RPC is registered after the controller exists; events emitted before that are simply dropped.
    let emit: EmitterPort = { changed: () => {}, notice: () => {} }
    const emitter: EmitterPort = {
      changed: (sessionID, goal) => emit.changed(sessionID, goal),
      notice: (notice) => emit.notice(notice),
    }

    if (probe) log.warn("probe mode: goal storage is read-only (OPENCODE_GOAL_PROBE); restore() will not persist anything")
    const store = new GoalStore(ctx.storage, (error) => log.error("goal storage write failed", { error: String(error) }), { readOnly: probe })

    // Agent-to-agent messaging lives here, inside the plugin's setup(): the tools and the unread hint below exist
    // only while the goal-plugin is enabled, and disappear with it. A worker's messages are tagged with the id of
    // its parent session (the "parent agent"), so each parent is both sender and receiver across parallel tasks.
    const messaging = new AgentMessaging(ctx.storage, systemClock, { readOnly: probe })
    // Sessions parked on a submitted lease. They have no running turn or delegated child, but they are NOT stale:
    // the goal is live and the agent is waiting for its merge turn. The controller's activity check sees one
    // virtual worker per parked session, so the evaluator abstains instead of judging the wait.
    const standbySessions = new Map<string, number>()
    // One counted record per storage key. The restore scan and a park can both see the same newly written
    // record; keying the count by the record's key makes the double increment a no-op.
    const countedStandbyKeys = new Set<string>()
    const addStandby = (key: string, sessionID: string): void => {
      if (countedStandbyKeys.has(key)) return
      countedStandbyKeys.add(key)
      standbySessions.set(sessionID, (standbySessions.get(sessionID) ?? 0) + 1)
    }
    const releaseStandby = (key: string, sessionID: string): void => {
      if (!countedStandbyKeys.delete(key)) return
      const count = standbySessions.get(sessionID) ?? 0
      if (count <= 1) standbySessions.delete(sessionID)
      else standbySessions.set(sessionID, count - 1)
    }
    void ctx.storage
      .scan({ prefix: STANDBY_PREFIX })
      .then(({ entries }) => {
        for (const entry of entries) {
          if (!isStandbyRecord(entry.value)) continue
          const sessionID = standbySessionFromKey(entry.key)
          if (!sessionID) continue
          addStandby(entry.key, sessionID)
        }
      })
      .catch((error) => log.warn("goal standby restore failed", { error: String(error) }))
    const agentIdFor = async (sessionID: string): Promise<string> => {
      const info = await ctx.session.get({ sessionID }).catch(() => undefined) as { parentID?: unknown } | undefined
      const parent = info?.parentID
      return typeof parent === "string" && parent !== "" && parent !== sessionID ? parent : sessionID
    }
    /**
     * Wake delivery. A wake a host refused (the addressed session already ended) is retried on the next message
     * to the same owner, keyed by the address `goal_msg_read` drains. The attempt cap stops a vanished session
     * being retried forever. Every real message is steered into the recipient's running turn: `queue` parked the
     * nudge invisibly until that turn ended (often minutes later, or never), which is exactly the delay users
     * saw. The durable inbox still holds the body and `goal_msg_read` drains it, so an immediate steer cannot
     * lose or double-deliver the message. There is no need to probe whether the recipient is active first.
     */
    const MAX_MESSAGE_WAKE_ATTEMPTS = 3
    const pendingMessageWakes = new Map<string, { sessionID: string; attempts: number }>()
    const deliverMessageWake = async (sessionID: string, address: string): Promise<"steer" | undefined> => {
      const delivery = "steer" as const
      try {
        await ctx.session.prompt({ sessionID, text: MESSAGE_WAKE_TEXT, delivery } as Parameters<typeof ctx.session.prompt>[0])
        pendingMessageWakes.delete(address)
        return delivery
      } catch (error) {
        const attempts = (pendingMessageWakes.get(address)?.attempts ?? 0) + 1
        if (attempts < MAX_MESSAGE_WAKE_ATTEMPTS) pendingMessageWakes.set(address, { sessionID, attempts })
        else pendingMessageWakes.delete(address)
        log.warn("goal message wake failed", { sessionID, address, delivery, attempts, error: String(error) })
        return undefined
      }
    }
    // A wake is a prompt, not durable state: a host restart can drop it after the message itself was stored.
    // Re-wake every address that still holds a real message at setup, so a mailbox can never be stranded by a
    // lost wake. Ack-only mail is deliberately inert even here (acks must not ping-pong across sessions).
    const replayMessageWakes = async (): Promise<void> => {
      if (probe) return
      const { entries } = await ctx.storage.scan({ prefix: MESSAGE_PREFIX })
      for (const entry of entries) {
        if (!entry.key.startsWith(MESSAGE_PREFIX)) continue
        const address = entry.key.slice(MESSAGE_PREFIX.length)
        if (!address || !Array.isArray(entry.value)) continue
        const wakeable = entry.value.some((message) =>
          message !== null && typeof message === "object" && (message as { ack?: unknown }).ack !== true,
        )
        if (!wakeable) continue
        await deliverMessageWake(address, address)
      }
    }
    /**
     * A failed judge reply belongs to the sender, not just the judge's owner: the caller that asked the question
     * is the one that must stop waiting. Address the toast to the sender and queue the same words in its inbox,
     * so the failure survives a turn boundary even if the toast is missed. No reply is claimed.
     */
    const notifyJudgeFailure = async (workerSessionID: string, sender: string, reason: string): Promise<void> => {
      const message = `Judge could not produce a reply: ${reason}. No reply was delivered.`
      emit.notice({ sessionID: sender, kind: "error", level: "warning", title: "Judge reply failed", message })
      try {
        await messaging.send(workerSessionID, sender, message)
      } catch (error) {
        log.warn("judge failure notice to sender failed", { sender, error: String(error) })
      }
    }
    /**
     * Judge message reply — the second half of the one judge flow (docs/judge-flow.md). A message addressed to
     * the judge child is delivered by prompting that child directly with a wrapped plain-text request; the
     * child's text is classified by the single dispatch point and a `reply` is delivered back to the sender.
     * No tool-calling wake is injected and the judge never uses goal_msg_read/goal_msg_send.
     */
    const replyViaJudge = async (workerSessionID: string, sender: string, body: string): Promise<boolean> => {
      if (probe) return false
      const model = await sessionModel(workerSessionID, lifetime.signal)
      if (!model) {
        log.warn("judge message reply: no model", { workerSessionID })
        await notifyJudgeFailure(workerSessionID, sender, "judge child model unavailable")
        return false
      }
      try {
        const { text } = await spawnEvaluator(workerSessionID, model, judgeMessageRequest(sender, body), lifetime.signal)
        const dispatched = classifyJudgeText({ kind: "message", to: sender }, text)
        if (dispatched.kind !== "reply") {
          await notifyJudgeFailure(workerSessionID, sender, dispatched.reason)
          return false
        }
        await messaging.send(workerSessionID, dispatched.to, dispatched.text)
        return true
      } catch (error) {
        log.warn("judge message reply failed", { workerSessionID, error: String(error) })
        await notifyJudgeFailure(workerSessionID, sender, String(error))
        return false
      }
    }
    /**
     * One parking path for the explicit tool and the submit hook: idempotent re-parks just refresh the record.
     * "ready" means the lease is already the merge head, so the live submitter lands it in this turn and no
     * standby record (and therefore no generic wake message) is created. "unavailable" means standby is off.
     */
    const parkStandby = async (
      sessionID: string,
      slug: string,
      address: string,
    ): Promise<"parked" | "ready" | "unavailable"> => {
      if (probe || !coordinatorStatePath) return "unavailable"
      const state = await readCoordinatorState(coordinatorStatePath)
      // A lease that is already the merge head needs no standby: its live submitter lands it this turn.
      // An unreadable state fails closed to parking.
      if (state && isMergeTurn(state, slug)) return "ready"
      const key = standbyKey(sessionID, slug)
      const record: StandbyRecord = { slug, address, at: systemClock.now() }
      await ctx.storage.set(key, record as unknown as Parameters<typeof ctx.storage.set>[1])
      addStandby(key, sessionID)
      return "parked"
    }
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "goal_msg_send",
        description: "Send a message to another session (two-way parallel-work messaging). `to` is the recipient's session id (a `ses_...` id, worker or parent); it resolves to the address its owner reads. `text` is the body. Your message is tagged with your own parent session id so the recipient can reply with goal_msg_send. Set `ack: true` for a bare acknowledgment: it is still stored and readable, but it does not wake the recipient, so acknowledgments cannot ping-pong.",
        input: {
          type: "object",
          properties: {
            to: { type: "string", description: "Recipient session id (worker or parent)" },
            text: { type: "string", description: "Message body" },
            ack: { type: "boolean", description: "Ack-only reply: deliver without waking the recipient" },
          },
          required: ["to", "text"],
        } as const,
        async execute(input, toolContext) {
          const to = typeof (input as { to?: unknown }).to === "string" ? (input as { to: string }).to.trim() : ""
          const text = typeof (input as { text?: unknown }).text === "string" ? (input as { text: string }).text : ""
          const ack = (input as { ack?: unknown }).ack === true
          if (!to || !text.trim()) return { content: "goal_msg_send needs a non-empty `to` session id and `text`." }
          // One address function on both sides: goal_msg_read and the unread hint drain `agentIdFor(sessionID)`.
          // Start the sender lookup, then batch the recipient lookup only on the normal path — a judge message
          // never uses the recipient address and should not pay for a second host read.
          const fromLookup = agentIdFor(toolContext.sessionID)
          // Judge child: deliver the message through the one judge flow — wrapped plain text in, classified
          // reply out. No tool-calling wake, no goal_msg_read drain. `evaluatorChildBySession` maps worker -> child.
          const judgeOwner = [...evaluatorChildBySession.entries()].find(([, child]) => child === to)?.[0]
          if (judgeOwner) {
            const from = await fromLookup
            const replied = await replyViaJudge(judgeOwner, from, text)
            // `replyViaJudge` already reports success by returning true. Counting the *sender's*
            // inbox said nothing about delivery to the recipient and depended on unrelated mail.
            return { content: replied
              ? `Judge replied to ${from}.`
              : `Judge could not produce a reply; no reply was delivered to ${from}.` }
          }
          const [from, address] = await Promise.all([fromLookup, agentIdFor(to)])
          // Wake on every real message. The old empty -> non-empty guard stranded a mailbox forever when one
          // wake was lost (host restart) or refused: later messages saw unread mail and skipped their wake.
          // The message is durable and goal_msg_read drains the whole inbox at once, so an extra prompt is
          // harmless; only acks stay inert, otherwise two sessions would ack each other forever.
          const retry = pendingMessageWakes.get(address)
          const message = await messaging.send(from, address, text, ack)
          let wake = ack ? "; ack (no wake)" : ""
          if (!probe && !ack) {
            const target = retry?.sessionID ?? to
            let delivered = await deliverMessageWake(target, address)
            // The addressed session can be gone (a worker that already finished). Fall back to the owner's own
            // session so a live parent still wakes and can drain the message addressed to it.
            if (delivered === undefined && target !== address) delivered = await deliverMessageWake(address, address)
            wake = delivered === undefined ? "; wake failed" : ""
          }
          return { content: `Sent to ${address} from ${from} (id ${message.id})${wake}.` }
        },
      })
      editor.add({
        name: "goal_reset_context",
        description: "Drop this session's older context in place and carry forward only a short recap you write yourself. `recap` is required and capped at 10 lines / 600 chars.",
        input: {
          type: "object",
          properties: {
            recap: { type: "string", description: "Compact latest-state handoff; a fresh session must be able to continue from it alone" },
          },
          required: ["recap"],
        } as const,
        async execute(input, toolContext) {
          const recap = typeof (input as { recap?: unknown }).recap === "string" ? (input as { recap: string }).recap : ""
          if (!recap.trim()) return { content: "goal_reset_context needs a non-empty `recap`." }
          // The recap is authored by the agent, never generated here. Enforce the cap before marking so an
          // oversized handoff cannot become the only thing carried into the next turn.
          const lines = recap.split("\n").length
          const chars = [...recap].length
          if (lines > RECAP_MAX_LINES || chars > RECAP_MAX_CHARS) {
            return { content: `goal_reset_context recap is too long: ${lines} lines / ${chars} chars; limit is ${RECAP_MAX_LINES} lines / ${RECAP_MAX_CHARS} chars. Shorten it and call again.` }
          }
          // Same one-shot path as /reset-context: the compaction hook consumes this mark once and installs a
          // per-session checkpoint carrying only the recap. No arm() or prompt here — normal evaluator and
          // no-progress rules govern what happens after the reset turn.
          resetPending.set(toolContext.sessionID, recap)
          try {
            await session.compact(toolContext.sessionID)
          } catch (error) {
            resetPending.delete(toolContext.sessionID)
            throw error
          }
          return { content: "Context reset. Same session ID; the next turn keeps only your recap as conversation history." }
        },
      })
      editor.add({
        name: "goal_msg_read",
        description: "Read and clear messages addressed to your parent agent's session id. Reply to a sender by passing its `from` id as `to` in goal_msg_send.",
        input: {
          type: "object",
          properties: {},
          required: [],
        } as const,
        async execute(_input, toolContext) {
          // The address lookup and the session-report load do not depend on each other; batch them so one
          // goal_msg_read call costs one round-trip instead of two.
          const [agent, reports] = await Promise.all([agentIdFor(toolContext.sessionID), loadSessionReports(ctx.storage).catch(() => [])])
          const messages = await messaging.drain(agent)
          const content = messages.length === 0
            ? `No messages for ${agent}.`
            : `${messages.length} message(s) for ${agent}:\n${messages.map((m) => `[${m.from}]${m.ack ? " (ack)" : ""} ${m.text}`).join("\n")}`
          const digest = renderSessionReports(reports, 6, 200)
          return { content: digest ? `${content}\n\n[session reports]\n${digest}` : content }
        },
      })
      editor.add({
        name: "goal_session_reports",
        description: "Read the newest text report captured automatically from each session when its turn ends.",
        input: {
          type: "object",
          properties: {
            limit: { type: "number", description: "Maximum number of reports to show" },
          },
          required: [],
        } as const,
        async execute(input) {
          const value = (input as { limit?: unknown }).limit
          const limit = typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 8
          const digest = renderSessionReports(await loadSessionReports(ctx.storage).catch(() => []), limit)
          return { content: digest || "No session reports yet." }
        },
      })
      editor.add({
        name: "goal_standby",
        description:
          "Park a submitted coordinator lease and end your turn: the system sends you a message and resumes you when your lease reaches the front of the merge queue. If the lease is already the merge head, nothing is parked and the reply directs you to land it in this turn. Call after `coordinator submit` with the claimed slug.",
        input: {
          type: "object",
          properties: {
            slug: { type: "string", description: "The wt/<slug> lease you submitted" },
          },
          required: ["slug"],
        } as const,
        async execute(input, toolContext) {
          const slug = typeof (input as { slug?: unknown }).slug === "string" ? (input as { slug: string }).slug.trim() : ""
          if (!slug) return { content: "goal_standby needs a non-empty `slug` (the lease you submitted)." }
          if (!coordinatorStatePath) return { content: "goal_standby: no coordinator repository detected; nothing to wait for." }
          const parked = await parkStandby(toolContext.sessionID, slug, await agentIdFor(toolContext.sessionID))
          if (parked === "ready") {
            return {
              content: `Lease ${slug} is already the merge head — no other lease is ahead. Land it in this turn: run \`coordinator merge-next --wait --target ${slug}\` from the main repo, then confirm it is done with \`coordinator status --json\`. No standby or wake message is needed.`,
            }
          }
          if (parked === "unavailable") {
            return {
              content: `Standby unavailable for ${slug}: no wake will be scheduled, so do not end your turn waiting for one. Check \`coordinator queue/status --json\` and land the lease from the main repo with \`coordinator merge-next --wait --target ${slug}\` when it is ready.`,
            }
          }
          return {
            content: `Standby registered for ${slug}. End your turn — the system will message you when your merge turn arrives, then run coordinator merge-next --wait --target ${slug} from the main repo.`,
          }
        },
      })
    })
    // Delegation-flow integration: a worker that submits through the coordinator is parked automatically, even
    // if it never calls goal_standby — unless its lease is already the merge head, in which case the live worker
    // lands it in the current turn. The submit output is the same durable signal the CLI prints on success;
    // a failed call or a mere transcript mention cannot park a session.
    await ctx.tool.hook("execute.after", (event) => {
      // A headless child runs in another OpenCode process, so its sessions and shells never reach this host's
      // event stream. The tool hook is the only in-process signal that the owner delegated work: a background
      // dispatch returns `{ status: "running" }` immediately, and its name stays pending until the headless
      // plugin injects the settled report. Counting it as a worker keeps the verdict gate from judging a turn
      // whose agents are still running — the failure in screenshot 123706, where the evaluator nudged a parent
      // that was still waiting on five dispatched agents.
      const signal = headlessToolSignal(event as unknown as HeadlessToolEvent)
      if (signal !== undefined) {
        if (signal.started) background.noteHeadless(signal.sessionID, signal.name)
        else background.settleHeadless(signal.sessionID, signal.name)
      }
      if (event.status !== "completed" || !/\b(shell|bash)\b/.test(event.tool)) return
      const submitted = standbySlugFromSubmitOutput(event.result)
      if (submitted) {
        void agentIdFor(event.sessionID)
          .then((address) => parkStandby(event.sessionID, submitted, address))
          .catch((error) => log.warn("goal submit standby failed", { sessionID: event.sessionID, error: String(error) }))
      }
      // Automatic room registration: a successful claim publishes this session on the lease through the
      // coordinator's own locked write path, so `peers` can message the agent without it remembering to run
      // `coordinator identify`. A transcript mention or a failed claim cannot trigger it.
      const claimed = claimedSlugFromClaimOutput(event.result)
      if (claimed && coordinatorBin) {
        const bin = coordinatorBin
        void (async () => {
          try {
            const code = await registerSessionOnLease(bin, ctx.location.directory, event.sessionID, claimed)
            if (code !== 0) log.warn("coordinator auto-identify failed", { sessionID: event.sessionID, slug: claimed, code })
          } catch (error) {
            log.warn("coordinator auto-identify failed", { sessionID: event.sessionID, slug: claimed, error: String(error) })
          }
        })()
      }
    })
    // The compactor and the controller need each other: the controller asks the compactor to compact at a loop boundary,
    // and the compactor asks the controller (and the background tracker) whether the session has work in flight.
    // The compactor is assigned before anything can call it, so the deferred closure is safe.
    let compactor!: AutoCompactor
    const controller: GoalController = new GoalController({
      config,
      directory: ctx.location.directory,
      commit,
      // A goal follows its session across directories; re-resolve the commit rule for the new checkout so the
      // agent's directives name the right branch and coordinator policy after a move.
      commitFor: (directory) => resolveCommitPolicy(config.commit, directory, coordinatorBin),
      session,
      evaluator,
      background: withStandbyActivity(background, (id) => standbySessions.has(id)),
      store,
      emitter,
      verifier: createVerifier(),
      compactAtBoundary: (sessionID, opts) => compactor.compactAtBoundary(sessionID, opts),
      estimateContext: async (sessionID) => estimateContextTokens((await ctx.session.context({ sessionID })) as readonly unknown[]),
      context: async (sessionID) => (await ctx.session.context({ sessionID })) as readonly unknown[],
      clock: systemClock,
      log,
    })
    compactor = new AutoCompactor({
      config,
      compact: (sessionID, opts) => session.compact(sessionID, opts),
      context: async (sessionID) => (await ctx.session.context({ sessionID })) as readonly unknown[],
      emitter,
      clock: systemClock,
      log,
      isBusy: async (sessionID) => {
        const work = await background.busy(sessionID).catch(() => ({ subagents: 0, shells: 0 }))
        return work.subagents + work.shells > 0 || controller.isExecuting(sessionID)
      },
    })

    // ---- RPC for clients (status line, dialogs, palette actions)
    const rpc = await ctx.rpc.register(GoalRpc, createRpcHandlers({ controller, log }))
    const quiet = (error: unknown) => log.warn("goal event emit failed", { error: String(error) })
    // Backstop mirror of the latest snapshot: the TUI reads it when both RPC paths are wedged (see core/mirror.ts).
    // Disabled in probe mode (read-only storage) and by OPENCODE_GOAL_MIRROR=0; best-effort, never throws.
    const mirrorEnabled = !probe && process.env.OPENCODE_GOAL_MIRROR !== "0"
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

    // ---- bare /goal-loop = update check
    // `plugins[].options.update` is the one source of truth, already parsed into `config.update` alongside
    // every other option. The check never blocks prompt admission: it is deferred to the next macrotask,
    // so a fast plugin disposal aborts it before any network request leaves the machine. An immediate
    // toast tells the user the check started; a second toast carries the result. `mode: off` (and probe
    // mode) keep the old status-only behavior.
    const updateTimers = new Set<ReturnType<typeof setTimeout>>()
    const scheduleUpdateCheck = (sessionID: string) => {
      if (probe || config.update.mode !== "auto") return
      emit.notice({
        sessionID,
        kind: "set",
        level: "info",
        title: "goal-loop update",
        message: `Checking GitHub for the ${config.update.channel} channel…`,
      })
      const timer = setTimeout(() => {
        updateTimers.delete(timer)
        if (lifetime.signal.aborted) return
        void (async () => {
          try {
            const result = await cliUpdate([], { env: process.env, cwd: ctx.location.directory })
            const text = (result.stdout || result.stderr).trim() || "Update check produced no output."
            if (!lifetime.signal.aborted) emit.notice({
              sessionID,
              kind: "set",
              level: result.code === 0 ? "info" : "warning",
              title: "goal-loop update",
              message: text,
            })
          } catch (error) {
            if (!lifetime.signal.aborted) emit.notice({
              sessionID,
              kind: "set",
              level: "warning",
              title: "goal-loop update",
              message: `Could not check for updates. ${userFacingError(error)}`,
            })
          }
        })()
      }, 0)
      updateTimers.add(timer)
    }
    const handleBareLoop = async (sessionID: string): Promise<"update" | "status"> => {
      if (probe || config.update.mode !== "auto") {
        await controller.status(sessionID)
        return "status"
      }
      scheduleUpdateCheck(sessionID)
      return "update"
    }

    // Sessions whose next compaction must replay a cold context: the explicit /reset-context command, the
    // `goal_reset_context` tool, or the compaction a goal-loop version bump requests at its boundary. The value is
    // the handoff recap ("" for the command and version bump); the hook consumes the entry exactly once and copies
    // it into a per-session checkpoint, so an ordinary auto-compaction keeps its normal summary. A Map keeps
    // concurrent sessions independent; each caller drops its own mark when compact() fails.
    const resetPending = new Map<string, string>()

    // ---- the /goal, /goal-loop and /reset-context commands
    await ctx.command.transform((editor) => {
      const addCommand = (name: string, description: string, loop: boolean) =>
        editor.add({
          name,
          description,
          execute: async ({ sessionID, prompt, delivery }) => {
            if (loop && (prompt.text ?? "").trim() === "") {
              await handleBareLoop(sessionID)
              return
            }
            const raw = prompt.text ?? ""
            // Status / clear / invalid are commands, not goals — never send them to the planner.
            const shouldPlan = parseGoalCommand(raw, config.maxConditionChars).type === "set"
            if (nestedHeadless && shouldPlan) {
              emit.notice({
                sessionID,
                kind: "set",
                level: "info",
                title: "goal-loop",
                message: "Nested headless worker: goal arming is disabled; the live terminal owner is the only judge.",
              })
              return
            }
            // One arm() for both command and prompt-hook paths: distil the body, then use that same text as the
            // kickoff and the armed condition. The raw words only survive as a provenance line.
            await arm({
              sessionID,
              raw,
              delivery,
              loop,
              admitted: false,
              dispatch: async (input) => { await controller.command({ ...input }) },
              ...(prompt.files ? { files: prompt.files } : {}),
              ...(prompt.agents ? { agents: prompt.agents } : {}),
              ...(prompt.skills ? { skills: prompt.skills } : {}),
            })
          },
        })
      addCommand("goal", DESCRIPTION, false)
      addCommand("goal-loop", LOOP_DESCRIPTION, true)

      // Same-session context reset. The host still performs a real compaction (so prior messages leave the model
      // request), but the compaction hook below stores an empty checkpoint instead of a native replay window.
      // No new session is created, so the session ID, its files and its history on disk all survive; only the
      // model-visible context is cleared.
      editor.add({
        name: "reset-context",
        description: "Drop this session's context in place, keeping the same session ID",
        execute: async ({ sessionID }) => {
          resetPending.set(sessionID, "")
          try {
            await session.compact(sessionID)
          } catch (error) {
            resetPending.delete(sessionID)
            throw error
          }
          emit.notice({
            sessionID,
            kind: "compact",
            level: "info",
            title: "goal-loop",
            message: "Context reset. Same session ID; the next turn starts with no conversation history.",
          })
        },
      })
    })

    await registerHooks({
      ctx,
      config,
      controller,
      evaluator,
      nestedHeadless,
      messaging,
      background,
      agentIdFor,
      handleBareLoop,
      arm,
      resetPending,
      isInjectedPrompt,
      plannerChildren,
      evaluatorChildren,
      seenBackgroundResults,
      isPluginReport,
      coldReplay: COLD_REPLAY,
    })

    // ---- coordinator standby watcher
    // Background tick only: an agent parked after `coordinator submit` never polls the queue inside its turn.
    // When its submitted lease reaches the FIFO head and no merge holds the lock, send one message through the
    // existing functional message/session path and steer the session back into its merge turn.
    // One tick at a time. A slow storage or coordinator read must not let the next 2s tick scan the same
    // entries and wake the same session twice. The flag is cleared in finally on every path, including returns.
    let standbyTickRunning = false
    const standbyWatcher = setInterval(() => {
      if (standbyTickRunning) return
      standbyTickRunning = true
      void (async () => {
        if (probe || !coordinatorStatePath) return
        const { entries } = await ctx.storage.scan({ prefix: STANDBY_PREFIX })
        if (entries.length === 0) return
        const state = await readCoordinatorState(coordinatorStatePath)
        if (!state) return
        const wakes: Array<{ key: string; record: StandbyRecord; address: string; sessionID: string; text: string }> = []
        for (const entry of entries) {
          if (!isStandbyRecord(entry.value)) continue
          const address = entry.value.address
          const sessionID = standbySessionFromKey(entry.key)
          if (!sessionID) continue
          // The key is authoritative for the target lease: a stale record body must not wake the wrong slug.
          const slug = standbySlugFromKey(entry.key) ?? entry.value.slug
          const lease = state.leases?.[slug]
          // Another agent can land or release the lease while we wait. Retire the standby so the session is not
          // marked active forever on a lease that can never reach its turn.
          if (!lease || lease.status === "done") {
            await ctx.storage.remove(entry.key)
            releaseStandby(entry.key, sessionID)
            continue
          }
          if (!isMergeTurn(state, slug)) continue
          // A still-executing turn does not need a steer; keep the record for the next tick instead of
          // interrupting work with a queue-plumbing message.
          if (controller.isExecuting(sessionID)) continue
          const text = mergeTurnWakeText(slug, coordinatorBin ?? "coordinator")
          // Clear every parked record before any awaited message or prompt: a slow delivery can then never
          // leave an entry for a later tick to wake again.
          await ctx.storage.remove(entry.key)
          releaseStandby(entry.key, sessionID)
          wakes.push({ key: entry.key, record: entry.value, address, sessionID, text })
        }
        for (const wake of wakes) {
          try {
            await messaging.send("goal-loop-coordinator", wake.address, wake.text)
          } catch (error) {
            // Without the durable message the agent has no wake at all; restore the record so the next tick retries.
            await ctx.storage.set(wake.key, wake.record as unknown as Parameters<typeof ctx.storage.set>[1])
            addStandby(wake.key, wake.sessionID)
            log.warn("goal standby message failed", { sessionID: wake.sessionID, error: String(error) })
            continue
          }
          // A merge-turn wake must steer the parked turn immediately, even when another lease of the same
          // session is still parked (the generic wake helper would queue that as "active"). If the host
          // refuses to resume the parked session, fall back to its parent address — the owner of the inbox
          // this message was just written to — so the wake cannot be lost to a finished worker session.
          const steer = (id: string) => ctx.session
            .prompt({ sessionID: id, text: wake.text, delivery: "steer" } as Parameters<typeof ctx.session.prompt>[0])
          let delivered = await steer(wake.sessionID)
            .then(() => true)
            .catch((error) => { log.warn("goal standby wake failed", { sessionID: wake.sessionID, error: String(error) }); return false })
          if (!delivered && wake.sessionID !== wake.address) {
            delivered = await steer(wake.address)
              .then(() => true)
              .catch((error) => { log.warn("goal standby owner wake failed", { sessionID: wake.address, error: String(error) }); return false })
          }
          if (!delivered) {
            // Both the parked session and its owner refused the wake. Restore the record so a later tick can
            // retry instead of leaving a durable message with no running turn to notice it.
            await ctx.storage.set(wake.key, wake.record as unknown as Parameters<typeof ctx.storage.set>[1])
            addStandby(wake.key, wake.sessionID)
            log.warn("goal standby wake undelivered; retrying next tick", { sessionID: wake.sessionID })
          }
        }
      })().catch((error) => log.warn("goal standby watcher failed", { error: String(error) }))
        .finally(() => { standbyTickRunning = false })
    }, 2_000)
    ;(standbyWatcher as { unref?: () => void }).unref?.()

    // ---- event pump with reconnect
    const route = createRouter({ controller, background, log, compactor })
    const terminalTypes = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"])
    // sessionID -> identity of the last terminal event whose report was captured. Keying on the turn's
    // event identity (not wall time) lets a new turn capture even seconds after the previous one, while
    // a replayed terminal event for the same turn is still ignored.
    const lastSessionReport = new Map<string, string>()
    const captureSessionReport = (event: ServerEvent) => {
      if (probe || !terminalTypes.has(event.type)) return
      const data = event.data as { sessionID?: unknown } | undefined
      const sessionID = typeof data?.sessionID === "string" ? data.sessionID : ""
      if (!sessionID) return
      const turnKey = event.id ?? (typeof event.durable?.seq === "number" ? `seq:${event.durable.seq}` : undefined)
      if (turnKey !== undefined && lastSessionReport.get(sessionID) === turnKey) return
      if (turnKey !== undefined) lastSessionReport.set(sessionID, turnKey)
      void (async () => {
        const messages = await ctx.session.context({ sessionID } as Parameters<typeof ctx.session.context>[0])
        const text = extractSessionReportText(messages as readonly unknown[])
        if (!text) return
        await saveSessionReport(ctx.storage, { sessionID, at: systemClock.now(), text })
      })().catch((error) => log.warn("session report capture failed", { sessionID, error: String(error) }))
    }
    void (async () => {
      let backoff = 500
      while (!lifetime.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({ signal: lifetime.signal })) {
            backoff = 500
            route(event as ServerEvent)
            captureSessionReport(event as ServerEvent)
          }
        } catch (error) {
          if (lifetime.signal.aborted) break
          log.warn("event stream dropped; reconnecting", { error: String(error) })
        }
        await abortableSleep(backoff, lifetime.signal)
        backoff = Math.min(backoff * 2, 15_000)
      }
    })()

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
      evaluatorChildBySession.clear()
      plannerChildByEvaluator.clear()
      for (const timer of updateTimers) clearTimeout(timer)
      updateTimers.clear()
      await restoring
      await restoringMessages
      await controller.dispose()
    }
  },
})

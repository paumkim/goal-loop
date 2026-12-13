/** Bridge from the plugin's `/loop` command to the queue-driven loop package.
 *
 * This is the only place the plugin reaches `packages/loop`. The queue engine owns the loop contract
 * (bounded completion, durable queue, planner-fed goals); the plugin only supplies the worker session
 * and the initial objective. Keeping the bridge injectable lets command tests avoid spawning the host CLI.
 *
 * Durability: `start` dispatches goal 1 synchronously, so the worker is fed the moment `/loop` is
 * admitted. A plugin-owned heartbeat re-ticks the queue afterward, so a worker that forgets `loop done`,
 * a dead planner, or a transient API failure cannot leave the queue silently stalled. The heartbeat is
 * best-effort and cancellable; it is not the only re-drive (done and manual tick also tick).
 */
import { existsSync } from "node:fs"
import { isAbsolute } from "node:path"
import { defaultCliPath, initConfig, loadConfigFromDir } from "../../../packages/loop/src/config.ts"
import { Engine, type Decision, type OpenCode } from "../../../packages/loop/src/engine.ts"
import { LiveOpenCode } from "../../../packages/loop/src/opencode.ts"
import { Q } from "../../../packages/loop/src/queue.ts"
import { errorMessage, errorSignature } from "../../core/errors/index.ts"

export interface QueueStartInput {
  readonly sessionID: string
  readonly objective: string
  readonly cwd?: string
  readonly maxLoops?: number
  readonly api?: OpenCode
  /** Re-tick cadence in ms. 0 disables the heartbeat (used by CLI-driven and test paths). */
  readonly heartbeatMs?: number
  /** Reports a failed heartbeat/manual tick. The tick is dropped and retried on the next beat, so
   * this callback is the only trace that the loop is stalled. An unchanged repeat failure is
   * reported once per failure run, not once per beat. */
  readonly onTickError?: (sessionID: string, error: unknown) => void
}

export interface QueueStartResult {
  readonly id: string
  readonly decision: Decision
}

export interface QueueStatusResult {
  readonly ok: boolean
  readonly status?: Record<string, number | string | boolean>
  readonly reason: string
}

const DEFAULT_HEARTBEAT_MS = 60_000
/** Guard against a registered command and a raw `/loop` prompt both admitting the same message. */
const DUPLICATE_WINDOW_MS = 2_000

interface SessionLoop {
  dir: string
  timer?: ReturnType<typeof setInterval>
  onTickError?: (sessionID: string, error: unknown) => void
  /** String() of the last reported tick failure; an identical repeat stays silent until a tick succeeds. */
  lastTickError?: string
}

const loops = new Map<string, SessionLoop>()
const recentStarts = new Map<string, number>()

/** Load the loop config with a portable launcher path: `initConfig` persists the initializing
 *  checkout's absolute `cliPath`, stale after the plugin moves. A missing absolute path falls
 *  back to this package's launcher; a relative/PATH name is the user's choice and stays. */
export function portableLoopConfig(dir: string) {
  const cfg = loadConfigFromDir(dir)
  if (cfg.cliPath && isAbsolute(cfg.cliPath) && !existsSync(cfg.cliPath)) return { ...cfg, cliPath: defaultCliPath() }
  return cfg
}

function clearHeartbeat(entry: SessionLoop): void {
  if (entry.timer) {
    clearInterval(entry.timer)
    entry.timer = undefined
  }
}

function stopHeartbeat(sessionID: string): void {
  const entry = loops.get(sessionID)
  if (entry) clearHeartbeat(entry)
  loops.delete(sessionID)
}

/** One heartbeat / manual re-drive. Exported so it can be tested and called by hosts without a timer. */
export function tickQueueLoop(
  sessionID: string,
  api?: OpenCode,
  onTickError?: (sessionID: string, error: unknown) => void,
): Decision | undefined {
  const entry = loops.get(sessionID)
  const dir = entry?.dir
  if (!dir) return undefined
  try {
    const cfg = portableLoopConfig(dir)
    // The session key is authoritative: redispatch in the session that owns this loop,
    // never in a stale parent read from an old queue or a separately-created session.
    const engine = new Engine({ ...cfg, parent: sessionID }, api ?? new LiveOpenCode())
    const decision = engine.tick()
    entry.lastTickError = undefined
    // A completed or stopped loop needs no more heartbeats.
    if (decision.action === "complete") stopHeartbeat(sessionID)
    return decision
  } catch (error) {
    // A broken tick must not crash the host's timer; the next beat retries. It must still leave a
    // trace — a persistently broken tick otherwise stalls the loop as silently as no heartbeat.
    reportTickError(entry, sessionID, error, onTickError ?? entry.onTickError)
    return undefined
  }
}

function reportTickError(
  entry: SessionLoop,
  sessionID: string,
  error: unknown,
  report: ((sessionID: string, error: unknown) => void) | undefined,
): void {
  if (!report) return
  const fingerprint = errorSignature(error)
  if (entry.lastTickError === fingerprint) return
  entry.lastTickError = fingerprint
  try {
    report(sessionID, error)
  } catch {
    // Reporting runs in the tick's catch; a throwing reporter must not take the heartbeat down.
  }
}

export function startQueueLoop(input: QueueStartInput): QueueStartResult {
  const key = `${input.sessionID}\u0000${input.objective}\u0000${input.maxLoops ?? ""}`
  const now = Date.now()
  const last = recentStarts.get(key)
  // A registered command and the raw prompt hook can both see the same message. Re-admitting it would
  // reset the queue and dispatch twice; collapse an identical start inside a short window.
  if (last !== undefined && now - last < DUPLICATE_WINDOW_MS) {
    const existing = queueStatus(input.sessionID, input.cwd)
    return {
      id: Q.goalId(input.objective),
      decision: { action: "work", reason: existing.reason },
    }
  }
  recentStarts.set(key, now)

  const cfg = initConfig({
    parent: input.sessionID,
    cwd: input.cwd ?? process.cwd(),
    maxLoops: input.maxLoops,
  })
  const api = input.api ?? new LiveOpenCode()
  const engine = new Engine(cfg, api)
  const cadence = input.heartbeatMs ?? DEFAULT_HEARTBEAT_MS

  try {
    const result = engine.start(input.objective)
    scheduleHeartbeat(input.sessionID, cfg.dir, api, cadence, result.decision, input.onTickError)
    return result
  } catch (error) {
    // A failed first dispatch leaves the objective queued (the engine rolls the active mark back).
    // Keep the heartbeat so a later beat finishes the job instead of stranding the queue.
    scheduleHeartbeat(input.sessionID, cfg.dir, api, cadence, { action: "idle", reason: "start failed" }, input.onTickError)
    throw error
  }
}

function scheduleHeartbeat(
  sessionID: string,
  dir: string,
  api: OpenCode,
  cadence: number,
  decision: Decision,
  onTickError?: (sessionID: string, error: unknown) => void,
): void {
  const entry = loops.get(sessionID) ?? { dir }
  entry.dir = dir
  if (onTickError) entry.onTickError = onTickError
  clearHeartbeat(entry)
  if (cadence > 0 && decision.action !== "complete") {
    const timer = setInterval(() => tickQueueLoop(sessionID, api), Math.min(cadence, 2_147_483_647)) // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
    ;(timer as { unref?: () => void }).unref?.()
    entry.timer = timer
  }
  loops.set(sessionID, entry)
}

/** Stop the queue loop for a session: cancel the heartbeat and mark the queue stopped so no tick,
 *  planner, or leftover heartbeat can dispatch again. Returns whether a queue was found. */
export function stopQueueLoop(sessionID: string, cwd?: string): boolean {
  const dir = loops.get(sessionID)?.dir ?? `${cwd ?? process.cwd()}/.goal-loop/loop`
  stopHeartbeat(sessionID)
  try {
    Q.stop(`${dir}/queue.jsonl`, Date.now(), "cleared")
    return true
  } catch (error) {
    // A failed stop is not "no queue loop was running": the heartbeat is already gone, but the queue
    // was never marked stopped, so a later tick or CLI dispatch can still run queued goals. The fold
    // to false stays (callers read it as not-stopped), but the failure must leave a trace.
    try {
      console.warn("queue loop stop failed; queue may still dispatch", { sessionID, error: errorSignature(error) })
    } catch {
      // Reporting runs in the stop's catch; a throwing reporter must not change the outcome.
    }
    return false
  }
}

export function queueStatus(sessionID: string, cwd?: string): QueueStatusResult {
  const dir = loops.get(sessionID)?.dir ?? `${cwd ?? process.cwd()}/.goal-loop/loop`
  try {
    const status = new Engine(portableLoopConfig(dir), new LiveOpenCode()).status()
    return { ok: true, status, reason: `queued=${status.queued} active=${status.active} done=${status.done}/${status.maxLoops}` }
  } catch (error) {
    return { ok: false, reason: errorMessage(error) }
  }
}

/** Test-only: forget every tracked loop and timer. */
export function resetQueueLoopsForTests(): void {
  for (const entry of loops.values()) clearHeartbeat(entry)
  loops.clear()
  recentStarts.clear()
}
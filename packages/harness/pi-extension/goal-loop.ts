/**
 * goal-loop native extension for Pi (Tier A).
 *
 * Registers /goal: `/goal <condition>` arms a goal, bare `/goal` shows
 * status, `/goal clear` disarms; a bare `stop` user prompt disarms at settle.
 * At `agent_before_settle` — Pi's final actionable boundary before a run
 * ends — the extension judges the finished turn with one headless,
 * tool-free nested Pi generation (`pi -p --no-tools --mode json`). A
 * `not_met` verdict requests one continuation with the evaluator's reason
 * appended as a hidden custom message; `met`/`impossible` clears the goal
 * and leaves a visible note. State persists as session custom entries, so a
 * resumed Pi session restores its armed goal. Self-contained on purpose:
 * Pi loads this single file from its extension discovery directories.
 */
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

interface PiExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
  readonly killed: boolean;
  readonly truncated: boolean;
}

interface SessionEntryLike {
  readonly type?: unknown;
  readonly customType?: unknown;
  readonly data?: unknown;
}

interface ExtensionContextLike {
  readonly cwd?: unknown;
  readonly sessionManager?: { getEntries?: () => unknown };
  readonly ui?: { notify?: (text: string, level?: string) => void };
}

interface PiLike {
  on(event: string, handler: (event: any, ctx: any) => any): unknown;
  registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: any) => Promise<void> | void }): void;
  sendUserMessage(content: string, options?: { deliverAs?: "steer" | "followUp" }): void;
  appendEntry(customType: string, data?: unknown): void;
  exec(command: string, args: string[], options?: { cwd?: string; timeout?: number }): Promise<PiExecResult>;
}

export interface GoalState {
  condition: string;
  continuations: number;
  maxContinuations: number;
  unreadableStreak: number;
}

export const STATE_CUSTOM_TYPE = "goal-loop-goal";
export const CONTINUATION_CUSTOM_TYPE = "goal-loop-continuation";
const MAX_CONTINUATIONS = 8;
const JUDGE_TIMEOUT_MS = 180_000;
/** Clear/interrupt aliases accepted by the Pi `/goal` command; duplicated because this file
 *  must stay self-contained for Pi's single-file extension loading. */
const CLEAR_ALIASES: ReadonlySet<string> = new Set(["clear", "stop", "off", "reset", "none", "cancel"]);

// Detection probe: lstat counts a dangling symlink as present; only ENOENT/ENOTDIR prove absence.
const presentOrUnknown = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
};

/**
 * True when a global or project stop marker is present (`goal-loop stop`).
 * The marker contract is owned by bin/goal-loop.mjs; duplicated here because Pi
 * loads this file alone. Keep it in sync with src/runtime/run-state.ts.
 */
export function isGoalLoopStopped(projectRoot: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const home = env.HOME?.trim() || homedir();
  const xdg = env.XDG_CONFIG_HOME;
  const configHome = xdg && isAbsolute(xdg) ? xdg : join(home, ".config");
  return presentOrUnknown(join(configHome, "goal-loop", "stopped")) || presentOrUnknown(join(projectRoot, ".goal-loop", "stopped"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Extracts readable text from an unknown thrown value. Never throws while reporting: a hostile
 *  `toString`, a null-prototype value, or a throwing `message` getter yields "[unprintable value]".
 *  Local copy of packages/harness/src/errors.ts because Pi loads this file alone. */
export function errorText(error: unknown): string {
  try {
    return error instanceof Error ? String(error.message) : String(error);
  } catch {
    return "[unprintable value]";
  }
}

/** Final assistant text from `pi -p --mode json` JSONL: last message_end assistant text blocks. */
export function finalTextFromPiJsonl(stdout: string): string {
  let final = "";
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record: unknown;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(record) || record.type !== "message_end") continue;
    const message = isRecord(record.message) ? record.message : undefined;
    if (!message || message.role !== "assistant" || !Array.isArray(message.content)) continue;
    const text = message.content
      .filter((b) => isRecord(b) && b.type === "text")
      .map((b) => (typeof b.text === "string" ? b.text : ""))
      .join("");
    if (text) final = text;
  }
  return final;
}

export function judgePromptText(condition: string, evidence: string): string {
  const tail = evidence.length > 12_000 ? evidence.slice(evidence.length - 12_000) : evidence;
  return [
    "You are the evaluator for a coding goal. Do not use tools. Judge only the evidence below.",
    `Goal condition: ${condition}`,
    "",
    "Evidence (the worker's last reply):",
    tail.trim() || "(the worker produced no text)",
    "",
    'Reply with exactly one JSON object and nothing else: {"verdict":"met"|"not_met"|"impossible","reason":"<one or two sentences citing the evidence>"}',
  ].join("\n");
}

export interface VerdictReply {
  readonly verdict: "met" | "not_met" | "impossible" | "unreadable";
  readonly reason: string;
}

/** Fail-closed verdict parse: anything but a well-formed verdict object is unreadable. */
export function parseVerdictReply(text: string): VerdictReply {
  const start = text.indexOf("{");
  if (start === -1) return { verdict: "unreadable", reason: "no JSON object in evaluator reply" };
  let depth = 0;
  let end = -1;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end === -1) return { verdict: "unreadable", reason: "unterminated JSON object in evaluator reply" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { verdict: "unreadable", reason: "evaluator reply JSON did not parse" };
  }
  if (!isRecord(parsed)) return { verdict: "unreadable", reason: "evaluator reply was not an object" };
  const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
  if (parsed.verdict !== "met" && parsed.verdict !== "not_met" && parsed.verdict !== "impossible") {
    return { verdict: "unreadable", reason: "evaluator verdict field missing or invalid" };
  }
  if (!reason) return { verdict: "unreadable", reason: "evaluator verdict had no reason" };
  return { verdict: parsed.verdict, reason };
}

export function continuationText(condition: string, reason: string, turn: number): string {
  return `The goal is not met yet (turn ${turn}). Evaluator: ${reason} Keep working on the goal condition: ${condition}`;
}

function contextMessages(event: any): unknown[] {
  return Array.isArray(event?.context?.contextMessages)
    ? event.context.contextMessages
    : Array.isArray(event?.messages)
      ? event.messages
      : [];
}

function lastRoleText(event: any, role: string): string {
  const messages = contextMessages(event);
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!isRecord(message) || message.role !== role) continue;
    if (typeof message.content === "string") return message.content;
    if (Array.isArray(message.content)) {
      const text = message.content
        .filter((b) => isRecord(b) && b.type === "text")
        .map((b) => (typeof b.text === "string" ? b.text : ""))
        .join("");
      if (text) return text;
    }
  }
  return "";
}

function lastAssistantText(event: any): string {
  return lastRoleText(event, "assistant");
}

function lastUserText(event: any): string {
  return lastRoleText(event, "user");
}

function restoreState(ctx: ExtensionContextLike): GoalState | undefined {
  const getEntries = ctx.sessionManager?.getEntries;
  if (typeof getEntries !== "function") return undefined;
  let restored: GoalState | undefined;
  let entries: unknown;
  try {
    entries = getEntries.call(ctx.sessionManager);
  } catch {
    return undefined;
  }
  if (!Array.isArray(entries)) return undefined;
  for (const entry of entries as SessionEntryLike[]) {
    if (entry.type !== "custom" || entry.customType !== STATE_CUSTOM_TYPE) continue;
    const data = entry.data;
    if (!isRecord(data) || typeof data.condition !== "string" || !data.condition.trim()) {
      restored = undefined;
      continue;
    }
    restored = {
      condition: data.condition,
      continuations: typeof data.continuations === "number" && Number.isFinite(data.continuations) && data.continuations > 0 ? Math.floor(data.continuations) : 0,
      maxContinuations: typeof data.maxContinuations === "number" && Number.isFinite(data.maxContinuations) && data.maxContinuations > 0 ? Math.max(1, Math.floor(data.maxContinuations)) : MAX_CONTINUATIONS,
      unreadableStreak: typeof data.unreadableStreak === "number" && Number.isFinite(data.unreadableStreak) && data.unreadableStreak >= 0 ? Math.floor(data.unreadableStreak) : 0,
    };
  }
  return restored;
}

export default function goalLoopExtension(pi: PiLike): void {
  // A stopped goal-loop registers no command and no settle handler, so Pi runs exactly as
  // without the extension; `goal-loop start` brings it back on the next Pi start.
  if (isGoalLoopStopped(process.cwd())) return;
  let active: GoalState | undefined;
  let judging = false;

  const persist = () => pi.appendEntry(STATE_CUSTOM_TYPE, active ?? { condition: null });
  const notify = (ctx: ExtensionContextLike, text: string) => {
    try {
      ctx.ui?.notify?.(text, "info");
    } catch {
      // Notification is best-effort; the verdict path must not depend on it.
    }
  };

  pi.on("session_start", (_event: any, ctx: ExtensionContextLike) => {
    active = restoreState(ctx);
  });

  pi.registerCommand("goal", {
    description: "Arm a goal-loop goal: /goal <condition> judges each finished turn; bare /goal shows status; /goal clear disarms.",
    handler: (args: string, ctx: ExtensionContextLike) => {
      const condition = args.trim();
      if (!condition) {
        notify(ctx, active ? `goal-loop: goal armed — ${active.condition} (${active.continuations}/${active.maxContinuations} continuations)` : "goal-loop: no goal armed");
        return;
      }
      if (CLEAR_ALIASES.has(condition.toLowerCase())) {
        active = undefined;
        persist();
        return;
      }
      active = { condition, continuations: 0, maxContinuations: MAX_CONTINUATIONS, unreadableStreak: 0 };
      persist();
      pi.sendUserMessage(`Work on this goal until it is met: ${condition}\nFinish with a summary of what changed and what evidence shows.`);
    },
  });

  pi.on("agent_before_settle", async (event: any, ctx: ExtensionContextLike) => {
    if (!active || judging) return undefined;
    if (event?.outcome === "aborted") return undefined;
    judging = true;
    try {
      const entries = Array.isArray(event?.entries) ? event.entries : [];
      const finishWithNote = (content: string) => {
        active = undefined;
        persist();
        notify(ctx, content);
        return { entries: [...entries, { type: "custom_message", customType: CONTINUATION_CUSTOM_TYPE, content, display: true }] };
      };

      // The installed instruction block promises typing exactly `stop` disarms.
      // Pi offers this extension no input hook, so settle — its last actionable
      // boundary — is where a bare `stop` user prompt disarms, before any
      // evaluator generation is spent continuing a goal the user just ended.
      if (lastUserText(event).trim().toLowerCase() === "stop") return finishWithNote("goal-loop: goal disarmed (stop)");

      const cwd = typeof ctx.cwd === "string" ? ctx.cwd : undefined;
      let reply: VerdictReply;
      try {
        const result = await pi.exec("pi", ["-p", "--no-session", "--no-tools", "--mode", "json", judgePromptText(active.condition, lastAssistantText(event))], {
          ...(cwd ? { cwd } : {}),
          timeout: JUDGE_TIMEOUT_MS,
        });
        reply = result.code === 0
          ? parseVerdictReply(finalTextFromPiJsonl(result.stdout))
          : { verdict: "unreadable", reason: `evaluator generation exited ${result.code}` };
      } catch (error) {
        reply = { verdict: "unreadable", reason: `evaluator generation failed: ${errorText(error)}` };
      }

      if (reply.verdict === "met") return finishWithNote(`goal-loop: condition met — ${reply.reason}`);
      if (reply.verdict === "impossible") return finishWithNote(`goal-loop: condition impossible — ${reply.reason}`);

      if (reply.verdict === "unreadable") {
        active.unreadableStreak++;
        if (active.unreadableStreak >= 2) return finishWithNote(`goal-loop: evaluator unreadable twice (${reply.reason}); goal disarmed`);
        reply = { verdict: "not_met", reason: "the evaluator reply was unreadable; finish with a short summary of concrete evidence (files changed, checks run)" };
      } else {
        active.unreadableStreak = 0;
      }

      active.continuations++;
      if (active.continuations > active.maxContinuations) {
        return finishWithNote(`goal-loop: continuation cap ${active.maxContinuations} reached (last verdict: ${reply.reason}); goal disarmed`);
      }
      persist();
      return {
        entries: [
          ...entries,
          {
            type: "custom_message",
            customType: CONTINUATION_CUSTOM_TYPE,
            content: continuationText(active.condition, reply.reason, active.continuations),
            display: false,
          },
        ],
        continue: true,
      };
    } finally {
      judging = false;
    }
  });
}

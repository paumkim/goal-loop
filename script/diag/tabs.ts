#!/usr/bin/env bun
/**
 * tabs: instant roster and controls for OpenCode session tabs in the current project.
 *
 * OpenCode calls a top-level session a "tab" (`cli.json` -> tabs.scope = "cwd"). Child
 * sessions are subagents and are deliberately excluded from the roster. Creation and
 * prompting go through the local HttpApi so the session is made at this project's location
 * without depending on a model call at launch time; `opencode --session <id>` then attaches
 * that session as a real tab in the terminal TUI.
 *
 *   `opencode session list --format json`   top-level sessions for this cwd
 *   `opencode api session.list`             parentage, outcome and busy/idle stamps
 *   `opencode api session.create`           create a session at an explicit location
 *   `opencode api session.prompt`           start its first turn without a model call here
 *
 * The API calls need the background service password. It is read from OPENCODE_PASSWORD or
 * ~/.config/opencode/service.json. Without it the roster still works; only STATUS/CHILDREN
 * degrade to "?" and create/open cannot run.
 *
 * Commands
 *   tabs | tabs list                       one-screen roster with counts, newest first
 *   tabs count                             machine-readable number of open tabs
 *   tabs new <title> [prompt]               create a tab, start it, and open it in the TUI
 *   tabs open <id|title|#N> [prompt]        resume an older tab with its context in the TUI
 *   tabs help                              print this reference
 *
 * Add `--no-tui` to `new`/`open` to create or prompt a session without attaching the terminal
 * (useful for agents working in the background). Prompt words starting with `-` need `--`
 * before them (e.g. `tabs new Title -- -prompt`); `--no-tui` is the only option token.
 * Run this from the project directory you want the tab to belong to; tabs are scoped to cwd.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type CliSession = {
  id: string;
  title: string;
  projectId: string;
  directory: string;
  updated: number;
};

type ApiSession = {
  id: string;
  parentID?: string;
  projectID: string;
  title: string;
  outcome?: string;
  time: { created: number; updated: number; busy: number; idle: number };
  location: { directory: string };
};

const ROOT = process.cwd();

let warnedInvalidServiceShape = false;

function warnInvalidServiceShape(): void {
  if (warnedInvalidServiceShape) return;
  warnedInvalidServiceShape = true;
  console.warn("warning: ~/.config/opencode/service.json has invalid shape; ignoring its password");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Salvage valid CLI sessions; a non-array payload is a shape failure, never an empty roster. */
export function parseCliSessions(value: unknown): CliSession[] {
  if (!Array.isArray(value)) {
    throw new Error("opencode session list returned invalid shape: expected an array of sessions");
  }
  const sessions: CliSession[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { id, title, directory, updated, projectId } = entry;
    if (typeof id !== "string" || typeof title !== "string" || typeof directory !== "string") continue;
    if (typeof updated !== "number" || !Number.isFinite(updated)) continue;
    sessions.push({ id, title, directory, updated, projectId: typeof projectId === "string" ? projectId : "" });
  }
  return sessions;
}

/** Keep every API session with a string id for status lookup; the rest degrade to "?" downstream. */
export function parseApiSessions(value: unknown): ApiSession[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is ApiSession => isRecord(entry) && typeof entry.id === "string");
}

/** Newest-first roster order: the header promises it, and #N resolution indexes the same array. */
export function sortTabsNewestFirst(tabs: CliSession[]): CliSession[] {
  return [...tabs].sort((a, b) => b.updated - a.updated);
}

export function servicePassword(): string | undefined {
  if (process.env.OPENCODE_PASSWORD) return process.env.OPENCODE_PASSWORD;
  try {
    const file = join(process.env.HOME ?? "", ".config", "opencode", "service.json");
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(parsed)) {
      warnInvalidServiceShape();
      return undefined;
    }
    const password = parsed.password;
    if (password === undefined) return undefined;
    if (typeof password !== "string") {
      warnInvalidServiceShape();
      return undefined;
    }
    return password;
  } catch (error) {
    // Absent and unparseable service files stay undefined; a coded fs failure
    // (looped/unreadable service.json) fails loudly instead of authenticating
    // with an empty password downstream.
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && code !== "ENOENT" && code !== "ENOTDIR") throw error;
    return undefined;
  }
}

function opencodeRaw(args: string[], auth: boolean): string | undefined {
  const env = auth ? { ...process.env, OPENCODE_PASSWORD: servicePassword() ?? "" } : process.env;
  try {
    return execFileSync("opencode", args, { cwd: ROOT, env, encoding: "utf8" });
  } catch {
    return undefined;
  }
}

function opencodeJson<T>(args: string[], auth = false): T | undefined {
  const out = opencodeRaw(args, auth);
  if (!out) return undefined;
  try {
    return JSON.parse(out) as T;
  } catch {
    return undefined;
  }
}

function api<T>(args: string[]): T | undefined {
  const response = opencodeJson<{ data: T }>(["api", ...args], true);
  return response?.data;
}

function requirePassword(): string {
  const password = servicePassword();
  if (!password) throw new Error("no OpenCode service password (set OPENCODE_PASSWORD or create ~/.config/opencode/service.json)");
  return password;
}

function age(ms: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function statusOf(session: ApiSession | undefined): string {
  if (!session || typeof session !== "object") return "?";
  const time: unknown = session.time;
  if (!isRecord(time)) return "?";
  const { busy, idle } = time;
  if (typeof busy !== "number" || !Number.isFinite(busy) || typeof idle !== "number" || !Number.isFinite(idle)) return "?";
  if (busy > idle) return "BUSY";
  if (typeof session.outcome === "string" && session.outcome && session.outcome !== "succeeded") return session.outcome.toUpperCase();
  return "idle";
}

function roster(): {
  tabs: CliSession[];
  byId: Map<string, ApiSession>;
  children: Map<string, number>;
} {
  // `session list` is project-scoped, not cwd-scoped: filter to this worktree's directory
  // so #N and the header cannot mix tabs from a sibling worktree.
  const rawTabs = opencodeJson<unknown>(["session", "list", "--format", "json"]);
  if (rawTabs === undefined) {
    throw new Error("could not list sessions via `opencode session list --format json`");
  }
  const tabs = sortTabsNewestFirst(parseCliSessions(rawTabs).filter((tab) => tab.directory === ROOT));
  // The API roster is supplementary: unavailable/invalid data degrades statuses to "?".
  const all = parseApiSessions(api<unknown>(["session.list", "--param", "limit=200"]));
  const byId = new Map(all.map((session) => [session.id, session]));
  const children = new Map<string, number>();
  for (const session of all) {
    if (typeof session.id !== "string") continue;
    if (typeof session.parentID === "string" && session.parentID) {
      children.set(session.parentID, (children.get(session.parentID) ?? 0) + 1);
    }
  }
  return { tabs, byId, children };
}

function printRoster(): void {
  const { tabs, byId, children } = roster();
  if (tabs.length === 0) {
    console.log(`No open tabs in ${ROOT}.`);
    return;
  }
  const statuses = tabs.map((tab) => statusOf(byId.get(tab.id)));
  const busy = statuses.filter((status) => status === "BUSY").length;
  const other = statuses.filter((status) => status !== "BUSY" && status !== "idle").length;
  const idle = tabs.length - busy - other;
  const detail = other ? `, ${other} other` : "";
  console.log(`TABS in ${ROOT}: ${tabs.length} open (${busy} busy, ${idle} idle${detail})`);
  console.log("");
  console.log("#   TITLE                 ID                               STATUS   KIDS  UPDATED");
  tabs.forEach((tab, index) => {
    const status = statusOf(byId.get(tab.id));
    console.log(
      `${String(index + 1).padEnd(4)}${tab.title.slice(0, 20).padEnd(21)}` +
        `${tab.id.padEnd(32)}${status.padEnd(9)}${String(children.get(tab.id) ?? 0).padEnd(6)}${age(tab.updated)}`,
    );
  });
  console.log("");
  console.log("Open a tab by id, unique title, or #N:  bun run tabs open <target> [prompt]");
  console.log("Create a tab:                          bun run tabs new <title> [prompt]");
}

function resolveTab(target: string, tabs: CliSession[]): CliSession {
  if (target.startsWith("ses_") && tabs.some((tab) => tab.id === target)) {
    return tabs.find((tab) => tab.id === target)!;
  }
  if (/^#\d+$/.test(target)) {
    const index = Number(target.slice(1)) - 1;
    const tab = tabs[index];
    if (tab) return tab;
  }
  const lower = target.toLowerCase();
  const exact = tabs.filter((tab) => tab.title.toLowerCase() === lower);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) {
    throw new Error(`ambiguous exact title "${target}": ${exact.map((tab) => tab.id).join(", ")}`);
  }
  const matches = tabs.filter((tab) => tab.title.toLowerCase().includes(lower));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new Error(`ambiguous title "${target}": ${matches.map((tab) => tab.id).join(", ")}`);
  }
  throw new Error(`no tab matches "${target}" — run 'bun run tabs' to see the roster`);
}

function attachTui(id: string): void {
  const result = spawnSync("opencode", ["--session", id], { cwd: ROOT, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}

function newTab(title: string, prompt: string, attach: boolean): void {
  requirePassword();
  const id = `ses_${randomBytes(12).toString("hex")}`;
  const created = api<ApiSession>([
    "session.create",
    "-d",
    JSON.stringify({ id, title, location: { directory: ROOT } }),
  ]);
  if (!created) throw new Error("session.create failed");
  console.log(`Created tab ${title} (${id}) in ${ROOT}`);
  if (prompt) {
    const sent = api<{ id: string }>([
      "session.prompt",
      "--param",
      `sessionID=${id}`,
      "-d",
      JSON.stringify({ text: prompt }),
    ]);
    if (!sent) console.warn("warning: first prompt was not accepted; type it in the TUI");
  }
  if (attach) attachTui(id);
  else console.log(`Open it in the terminal TUI with: opencode --session ${id}`);
}

function openTab(target: string, prompt: string, attach: boolean): void {
  const tab = resolveTab(target, roster().tabs);
  if (prompt) {
    requirePassword();
    const sent = api<{ id: string }>([
      "session.prompt",
      "--param",
      `sessionID=${tab.id}`,
      "-d",
      JSON.stringify({ text: prompt }),
    ]);
    if (!sent) console.warn("warning: prompt was not accepted; type it in the TUI");
  }
  console.log(`Opening tab ${tab.title} (${tab.id}) from ${ROOT}`);
  if (attach) attachTui(tab.id);
  else console.log(`Open it in the terminal TUI with: opencode --session ${tab.id}`);
}

/** Parse `new`/`open` args: `--no-tui` is an exact option, `--` preserves prompt tokens verbatim. */
function parseTargetArgs(rest: string[]): { target: string; prompt: string; attach: boolean } {
  const sep = rest.indexOf("--");
  const options = sep === -1 ? rest : rest.slice(0, sep);
  const content = sep === -1 ? [] : rest.slice(sep + 1);
  const attach = !options.includes("--no-tui");
  const words = [...options.filter((arg) => arg !== "--no-tui"), ...content];
  const target = words[0] ?? "";
  const prompt = words.slice(1).join(" ").trim();
  return { target, prompt, attach };
}

const TABS_USAGE = "usage: tabs [list|count|new <title> [prompt]|open <id|title|#N> [prompt]|help] [--no-tui] [-- <verbatim prompt>]";
const NEW_USAGE = "usage: tabs new <title> [prompt] [--no-tui] [-- <verbatim prompt>]";
const OPEN_USAGE = "usage: tabs open <id|title|#N> [prompt] [--no-tui] [-- <verbatim prompt>]";

/** Shape errors exit 2 with usage on stderr; runtime failures keep throwing from below. */
function usageExit(message: string): never {
  console.error(message);
  process.exit(2);
}

/** Reject option-section tokens (before `--`) other than the exact `--no-tui`, before any roster/create call. */
function rejectBadOptions(rest: string[], usage: string): void {
  const sep = rest.indexOf("--");
  const options = sep === -1 ? rest : rest.slice(0, sep);
  if (options.some((token) => token.startsWith("-") && token !== "--no-tui")) usageExit(usage);
  if (options.filter((token) => token === "--no-tui").length > 1) usageExit(usage);
}

function main(): void {
  const [command = "list", ...rest] = process.argv.slice(2);
  switch (command) {
    case "list":
      if (rest.length > 0) usageExit(TABS_USAGE);
      return printRoster();
    case "count": {
      if (rest.length > 0) usageExit(TABS_USAGE);
      const { tabs } = roster();
      console.log(String(tabs.length));
      return;
    }
    case "new": {
      rejectBadOptions(rest, NEW_USAGE);
      const { target: title, prompt, attach } = parseTargetArgs(rest);
      if (!title.trim()) usageExit(NEW_USAGE);
      return newTab(title, prompt, attach);
    }
    case "open": {
      rejectBadOptions(rest, OPEN_USAGE);
      const { target, prompt, attach } = parseTargetArgs(rest);
      if (!target.trim()) usageExit(OPEN_USAGE);
      return openTab(target, prompt, attach);
    }
    case "help":
    case "--help":
    case "-h":
      if (rest.length > 0) usageExit(TABS_USAGE);
      console.log(readFileSync(join(import.meta.dir, "tabs.ts"), "utf8").split("*/")[0]!.replace(/^\/\*\*\s*/, ""));
      return;
    default:
      usageExit(`${TABS_USAGE}\nunknown command "${command}" — try 'bun run tabs help'`);
  }
}

if (import.meta.main) main();

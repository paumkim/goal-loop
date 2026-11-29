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
 * (useful for agents working in the background). Run this from the project directory you want
 * the tab to belong to; tabs are scoped to cwd.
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

function servicePassword(): string | undefined {
  if (process.env.OPENCODE_PASSWORD) return process.env.OPENCODE_PASSWORD;
  try {
    const file = join(process.env.HOME ?? "", ".config", "opencode", "service.json");
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { password?: string };
    return parsed.password;
  } catch {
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
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function statusOf(session: ApiSession | undefined): string {
  if (!session) return "?";
  const { busy, idle } = session.time;
  if (busy > idle) return "BUSY";
  if (session.outcome && session.outcome !== "succeeded") return session.outcome.toUpperCase();
  return "idle";
}

function roster(): {
  tabs: CliSession[];
  byId: Map<string, ApiSession>;
  children: Map<string, number>;
} {
  const tabs = opencodeJson<CliSession[]>(["session", "list", "--format", "json"]) ?? [];
  const all = api<ApiSession[]>(["session.list", "--param", "limit=200"]) ?? [];
  const byId = new Map(all.map((session) => [session.id, session]));
  const children = new Map<string, number>();
  for (const session of all) {
    if (session.parentID) children.set(session.parentID, (children.get(session.parentID) ?? 0) + 1);
  }
  return { tabs, byId, children };
}

function printRoster(): void {
  const { tabs, byId, children } = roster();
  if (tabs.length === 0) {
    console.log(`No open tabs in ${ROOT}.`);
    return;
  }
  const busy = tabs.filter((tab) => statusOf(byId.get(tab.id)) === "BUSY").length;
  console.log(`TABS in ${ROOT}: ${tabs.length} open (${busy} busy, ${tabs.length - busy} idle)`);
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
  const matches = tabs.filter((tab) => tab.title.toLowerCase().includes(target.toLowerCase()));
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

function main(): void {
  const [command = "list", ...rest] = process.argv.slice(2);
  switch (command) {
    case "list":
      return printRoster();
    case "count": {
      const { tabs } = roster();
      console.log(String(tabs.length));
      return;
    }
    case "new": {
      const title = rest.find((arg) => !arg.startsWith("--"));
      const prompt = rest.filter((arg) => !arg.startsWith("--")).slice(1).join(" ").trim();
      if (!title) throw new Error("usage: tabs new <title> [prompt] [--no-tui]");
      return newTab(title, prompt, !rest.includes("--no-tui"));
    }
    case "open": {
      const target = rest.find((arg) => !arg.startsWith("--"));
      const prompt = rest.filter((arg) => !arg.startsWith("--")).slice(1).join(" ").trim();
      if (!target) throw new Error("usage: tabs open <id|title|#N> [prompt] [--no-tui]");
      return openTab(target, prompt, !rest.includes("--no-tui"));
    }
    case "help":
    case "--help":
    case "-h":
      console.log(readFileSync(join(import.meta.dir, "tabs.ts"), "utf8").split("*/")[0]!.replace(/^\/\*\*\s*/, ""));
      return;
    default:
      throw new Error(`unknown command "${command}" — try 'bun run tabs help'`);
  }
}

if (import.meta.main) main();

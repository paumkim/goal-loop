import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./engine.ts";

export const DEFAULTS = {
  dir: ".term/loop",
  minQueue: 3,
  staleMs: 600_000,
  plannerAgent: "general",
  planCooldownMs: 120_000,
  maxLoops: 5,
} as const;

/** Absolute path to this package's launcher. Derived from the module location, so it works from a
 *  worktree or an installed copy without `loop` being on PATH. */
export function defaultCliPath(): string {
  try {
    return fileURLToPath(new URL("../bin/loop.mjs", import.meta.url));
  } catch {
    return "loop";
  }
}

/**
 * A finite number or the default. JSON and CLI flags can deliver NaN, null or a string; a NaN cap
 * would make every `completed >= maxLoops` comparison false and silently remove the loop's hard stop.
 */
const numeric = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** Finite, floored and clamped into [min, max]. `maxLoops: 0` or a negative value used to disable the
 *  loop's only work gate (`completed >= maxLoops` is true at zero completed), so the lower bound is 1:
 *  maxLoops must name a real number of completed goals. */
const clampInt = (value: unknown, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number => {
  const n = numeric(value, fallback);
  return Math.min(max, Math.max(min, Math.floor(n)));
};

export function configPath(cwd = process.cwd()): string {
  return `${cwd}/${DEFAULTS.dir}/config.json`;
}

/** Read config from an explicit loop directory (`<dir>/config.json`, `<dir>/queue.jsonl`). */
export function loadConfigFromDir(dir: string): Config {
  const path = `${dir}/config.json`;
  let raw: Partial<Config>;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Config>;
  } catch (error) {
    // Only a genuinely absent file is "no config". A malformed or unreadable file must surface its
    // own failure instead of sending the user to `loop init`, which would overwrite the real config.
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new Error(`loop: no config at ${path}. Run: loop init --parent <session-id>`);
    }
    throw new Error(`loop: could not read config at ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!raw || typeof raw !== "object" || !raw.parent || typeof raw.parent !== "string") {
    throw new Error(`loop: config at ${path} has no parent session id`);
  }
  return {
    parent: raw.parent,
    dir: raw.dir ?? dir,
    minQueue: clampInt(raw.minQueue, DEFAULTS.minQueue, 1),
    staleMs: clampInt(raw.staleMs, DEFAULTS.staleMs, 0),
    plannerAgent: typeof raw.plannerAgent === "string" && raw.plannerAgent.trim() !== "" ? raw.plannerAgent : DEFAULTS.plannerAgent,
    planCooldownMs: clampInt(raw.planCooldownMs, DEFAULTS.planCooldownMs, 0),
    maxLoops: clampInt(raw.maxLoops, DEFAULTS.maxLoops, 1, 1000),
    cliPath: typeof raw.cliPath === "string" && raw.cliPath !== "" ? raw.cliPath : defaultCliPath(),
  };
}

export function loadConfig(cwd = process.cwd()): Config {
  return loadConfigFromDir(`${cwd}/${DEFAULTS.dir}`);
}

export interface InitArgs {
  parent: string;
  cwd?: string;
  /** Explicit loop directory. Wins over `cwd` when both are set. */
  dir?: string;
  minQueue?: number;
  staleMs?: number;
  plannerAgent?: string;
  planCooldownMs?: number;
  maxLoops?: number;
  cliPath?: string;
}

export function initConfig(args: InitArgs): Config {
  const dir = args.dir ?? `${args.cwd ?? process.cwd()}/${DEFAULTS.dir}`;
  const cfg: Config = {
    parent: args.parent,
    dir,
    minQueue: clampInt(args.minQueue, DEFAULTS.minQueue, 1),
    staleMs: clampInt(args.staleMs, DEFAULTS.staleMs, 0),
    plannerAgent: typeof args.plannerAgent === "string" && args.plannerAgent.trim() !== "" ? args.plannerAgent : DEFAULTS.plannerAgent,
    planCooldownMs: clampInt(args.planCooldownMs, DEFAULTS.planCooldownMs, 0),
    maxLoops: clampInt(args.maxLoops, DEFAULTS.maxLoops, 1, 1000),
    cliPath: args.cliPath ?? defaultCliPath(),
  };
  mkdirSync(dirname(`${dir}/config.json`), { recursive: true });
  writeFileSync(`${dir}/config.json`, JSON.stringify(cfg, null, 2) + "\n");
  return cfg;
}

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./engine.ts";
import { errorText } from "./errors.ts";
import { safeHead } from "./text.ts";

export const DEFAULTS = {
  dir: ".goal-loop/loop",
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

/** Invalid-field warnings already emitted, keyed by path + field + value: the queue adapter reloads
 *  config on every heartbeat tick, so each distinct bad value warns once per process, not once per read. */
const invalidFieldWarned = new Set<string>();

function warnInvalidField(path: string, field: string, value: unknown, expected: string): void {
  let rendered: string;
  try {
    rendered = safeHead(JSON.stringify(value) ?? String(value), 120);
  } catch {
    rendered = safeHead(String(value), 120);
  }
  const key = `${path} ${field} ${rendered}`;
  if (invalidFieldWarned.has(key)) return;
  invalidFieldWarned.add(key);
  try {
    console.warn(`loop config: ${field} in ${path} has invalid shape: expected ${expected}, got ${rendered}; using default`);
  } catch {
    /* logging is best-effort: a throwing logger must not break the read */
  }
}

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
    throw new Error(`loop: could not read config at ${path}: ${errorText(error)}`, { cause: error });
  }
  if (!raw || typeof raw !== "object" || !raw.parent || typeof raw.parent !== "string") {
    throw new Error(`loop: config at ${path} has no parent session id`);
  }
  // A present-but-wrong-shaped field is not "unset": `dir: 42` became the queue path "42", a
  // string plannerAgent/clipath or a non-numeric cap silently read as defaults. Absent stays
  // silent (older configs load at defaults); invalid values keep the same fallbacks as before,
  // now with a trace. Finite numbers that clamp (maxLoops: 0 -> 1) are valid shape, no warning.
  const numericField = (field: "minQueue" | "staleMs" | "planCooldownMs" | "maxLoops", value: unknown, fallback: number, min: number, max?: number): number => {
    if (value !== undefined && !(typeof value === "number" && Number.isFinite(value))) {
      warnInvalidField(path, field, value, "a finite number");
    }
    return max === undefined ? clampInt(value, fallback, min) : clampInt(value, fallback, min, max);
  };
  let cfgDir = dir;
  if (raw.dir !== undefined) {
    if (typeof raw.dir === "string" && raw.dir.trim() !== "") cfgDir = raw.dir;
    else warnInvalidField(path, "dir", raw.dir, "a non-empty string");
  }
  let plannerAgent: string = DEFAULTS.plannerAgent;
  if (raw.plannerAgent !== undefined) {
    if (typeof raw.plannerAgent === "string" && raw.plannerAgent.trim() !== "") plannerAgent = raw.plannerAgent;
    else warnInvalidField(path, "plannerAgent", raw.plannerAgent, "a non-empty string");
  }
  let cliPath = defaultCliPath();
  if (raw.cliPath !== undefined) {
    if (typeof raw.cliPath === "string" && raw.cliPath.trim() !== "") cliPath = raw.cliPath;
    else warnInvalidField(path, "cliPath", raw.cliPath, "a non-empty string");
  }
  return {
    parent: raw.parent,
    dir: cfgDir,
    minQueue: numericField("minQueue", raw.minQueue, DEFAULTS.minQueue, 1),
    staleMs: numericField("staleMs", raw.staleMs, DEFAULTS.staleMs, 0),
    plannerAgent,
    planCooldownMs: numericField("planCooldownMs", raw.planCooldownMs, DEFAULTS.planCooldownMs, 0),
    maxLoops: numericField("maxLoops", raw.maxLoops, DEFAULTS.maxLoops, 1, 1000),
    cliPath,
  };
}

export function loadConfig(cwd = process.cwd()): Config {
  return loadConfigFromDir(`${cwd}/${DEFAULTS.dir}`);
}

interface InitArgs {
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

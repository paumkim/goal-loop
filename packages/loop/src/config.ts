import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Config } from "./engine.ts";

export const DEFAULTS = {
  dir: ".term/loop",
  minQueue: 3,
  staleMs: 600_000,
  plannerAgent: "general",
  planCooldownMs: 120_000,
  maxLoops: 5,
} as const;

/**
 * A finite number or the default. JSON and CLI flags can deliver NaN, null or a string; a NaN cap
 * would make every `completed >= maxLoops` comparison false and silently remove the loop's hard stop.
 */
const numeric = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

export function configPath(cwd = process.cwd()): string {
  return `${cwd}/${DEFAULTS.dir}/config.json`;
}

export function loadConfig(cwd = process.cwd()): Config {
  const path = configPath(cwd);
  let raw: Partial<Config>;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Config>;
  } catch {
    throw new Error(`loop: no config at ${path}. Run: loop init --parent <session-id>`);
  }
  if (!raw.parent || typeof raw.parent !== "string") {
    throw new Error(`loop: config at ${path} has no parent session id`);
  }
  return {
    parent: raw.parent,
    dir: raw.dir ?? `${cwd}/${DEFAULTS.dir}`,
    minQueue: numeric(raw.minQueue, DEFAULTS.minQueue),
    staleMs: numeric(raw.staleMs, DEFAULTS.staleMs),
    plannerAgent: raw.plannerAgent ?? DEFAULTS.plannerAgent,
    planCooldownMs: numeric(raw.planCooldownMs, DEFAULTS.planCooldownMs),
    maxLoops: numeric(raw.maxLoops, DEFAULTS.maxLoops),
  };
}

export interface InitArgs {
  parent: string;
  cwd?: string;
  minQueue?: number;
  staleMs?: number;
  plannerAgent?: string;
  planCooldownMs?: number;
  maxLoops?: number;
}

export function initConfig(args: InitArgs): Config {
  const cwd = args.cwd ?? process.cwd();
  const dir = `${cwd}/${DEFAULTS.dir}`;
  const cfg: Config = {
    parent: args.parent,
    dir,
    minQueue: numeric(args.minQueue, DEFAULTS.minQueue),
    staleMs: numeric(args.staleMs, DEFAULTS.staleMs),
    plannerAgent: args.plannerAgent ?? DEFAULTS.plannerAgent,
    planCooldownMs: numeric(args.planCooldownMs, DEFAULTS.planCooldownMs),
    maxLoops: numeric(args.maxLoops, DEFAULTS.maxLoops),
  };
  mkdirSync(dirname(configPath(cwd)), { recursive: true });
  writeFileSync(configPath(cwd), JSON.stringify(cfg, null, 2) + "\n");
  return cfg;
}

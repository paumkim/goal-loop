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
    minQueue: raw.minQueue ?? DEFAULTS.minQueue,
    staleMs: raw.staleMs ?? DEFAULTS.staleMs,
    plannerAgent: raw.plannerAgent ?? DEFAULTS.plannerAgent,
    planCooldownMs: raw.planCooldownMs ?? DEFAULTS.planCooldownMs,
    maxLoops: raw.maxLoops ?? DEFAULTS.maxLoops,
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
    minQueue: args.minQueue ?? DEFAULTS.minQueue,
    staleMs: args.staleMs ?? DEFAULTS.staleMs,
    plannerAgent: args.plannerAgent ?? DEFAULTS.plannerAgent,
    planCooldownMs: args.planCooldownMs ?? DEFAULTS.planCooldownMs,
    maxLoops: args.maxLoops ?? DEFAULTS.maxLoops,
  };
  mkdirSync(dirname(configPath(cwd)), { recursive: true });
  writeFileSync(configPath(cwd), JSON.stringify(cfg, null, 2) + "\n");
  return cfg;
}

/**
 * Detection: a harness is detected when one of its binaries resolves on
 * PATH. Config-dir presence is reported as a hint only — a stale config
 * folder must never read as an installed harness. All probes are injectable
 * so tests run against a fake PATH.
 */
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { resolveConfigDir, resolveHomeDir } from "./user-roots.ts";
import type { HarnessId, HarnessProvider } from "./types.ts";

export interface Detection {
  readonly id: HarnessId;
  readonly found: boolean;
  readonly binary?: string;
  readonly configHints: readonly string[];
}

export interface DetectDeps {
  /** PATH string to search. Defaults to process.env.PATH. */
  readonly pathEnv?: string;
  readonly isExecutable?: (path: string) => boolean;
  readonly exists?: (path: string) => boolean;
}

function defaultExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findOnPath(name: string, deps: DetectDeps = {}): string | undefined {
  const isExecutable = deps.isExecutable ?? defaultExecutable;
  const pathEnv = deps.pathEnv ?? process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/** Known config locations per harness, for hint reporting only. */
function configHintsFor(id: HarnessId, homeDir: string, configDir: string): string[] {
  const hints: Record<HarnessId, string[]> = {
    opencode: [join(configDir, "opencode", "opencode.jsonc"), join(configDir, "opencode", "opencode.json")],
    "claude-code": [join(homeDir, ".claude", "settings.json")],
    codex: [join(homeDir, ".codex", "config.toml")],
    pi: [join(homeDir, ".pi", "agent", "settings.json")],
    kilo: [join(configDir, "kilo", "kilo.jsonc")],
    cline: [join(homeDir, ".cline")],
    kiro: [join(homeDir, ".kiro", "agents")],
    "oh-my-pi": [join(homeDir, ".omp", "agent")],
  };
  return hints[id];
}

export function detectProvider(provider: HarnessProvider, deps: DetectDeps & { readonly homeDir?: string; readonly configDir?: string } = {}): Detection {
  const homeDir = deps.homeDir ?? resolveHomeDir();
  const configDir = deps.configDir ?? resolveConfigDir(homeDir);
  const exists = deps.exists ?? ((p: string) => {
    try {
      accessSync(p);
      return true;
    } catch {
      return false;
    }
  });
  let binary: string | undefined;
  for (const name of provider.binaries) {
    binary = findOnPath(name, deps);
    if (binary) break;
  }
  return {
    id: provider.id,
    found: binary !== undefined,
    ...(binary ? { binary } : {}),
    configHints: configHintsFor(provider.id, homeDir, configDir).filter((p) => exists(p)),
  };
}

export function detectAll(providers: readonly HarnessProvider[], deps: DetectDeps & { readonly homeDir?: string; readonly configDir?: string } = {}): Detection[] {
  return providers.map((p) => detectProvider(p, deps));
}

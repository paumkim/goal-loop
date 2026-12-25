/**
 * Type declarations for bin/goal-loop.mjs. Zero runtime dependencies;
 * this file ships with the package so TypeScript consumers can type-check
 * imports of the CLI module.
 */
export const PLUGIN_SPEC: string;

export interface ScopeResolution {
  scope: "global" | "project";
  dir: string;
  file: string;
}

/** The resolved stop-marker location for `goal-loop start` / `goal-loop stop`. */
export interface RunScopeResolution {
  scope: "global" | "project";
  dir: string;
  file: string;
}

export interface CliOptions {
  env?: { [key: string]: string | undefined };
  cwd?: string;
  homedir?: string;
  /** uninstall --self: the script to delete. Defaults to process.argv[1]; tests inject it. */
  selfPath?: string;
  /** Injectable fetch for update checks (tests pass a stub; production uses globalThis.fetch). */
  fetch?: (url: string, init?: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
  }) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;
  /** Wall-clock budget for one update check, in milliseconds. */
  timeoutMs?: number;
  /** Pre-resolved update preferences; skips reading the preferences file. */
  prefs?: UpdatePrefs;
  /** Fenced trace sink for present-but-invalid stored update prefs (read fallbacks unchanged); a throwing sink never breaks a read. `runCli` installs a deduping collector onto stderr when absent. */
  onInvalid?: (message: string) => void;
  /** `opencode --version` output for the install-time floor check; tests inject it. Undefined probes PATH, null means absent. */
  opencodeVersion?: string | null;
  /** `goal-loop flow` without subcommands: whether stdin is a terminal. Undefined probes `process.stdin.isTTY`. */
  stdinIsTTY?: boolean;
  /** `goal-loop flow` menu input line reader; tests inject queued lines. Null means EOF. */
  flowReadLine?: () => Promise<string | null> | string | null;
  /** `goal-loop flow` menu output sink; defaults to `process.stdout.write`. */
  flowWrite?: (text: string) => void;
  /** Bare `goal-loop` dashboard: whether stdin is a terminal. Undefined probes `process.stdin.isTTY`. */
  dashboardStdinIsTTY?: boolean;
  /** Bare `goal-loop` dashboard input line reader; tests inject queued lines. Null means EOF. */
  dashboardReadLine?: () => Promise<string | null> | string | null;
  /** Bare `goal-loop` dashboard output sink; defaults to `process.stdout.write`. */
  dashboardWrite?: (text: string) => void;
}

/** The work-flow selection a project config resolves to. */
export interface WorkFlowSelection {
  flow: "maintain" | "pentest" | "rea" | "research-first";
  source: "nested" | "flat" | "default";
  configuredFlow?: string;
  target?: string;
  resolvedTarget?: string;
  targetSource?: "nested" | "flat";
  projectRoot: string;
  configPath: string;
  malformed: boolean;
  malformedError?: string;
}

/** A selection to write with `applySelection`; `target` only applies to pentest or rea. */
export interface WorkFlowSelectionInput {
  flow: "maintain" | "pentest" | "rea" | "research-first";
  target?: string;
}

export interface UpdatePrefs {
  channel: "main" | "dev";
  mode: "auto" | "off";
}

export interface LatestRef {
  channel: "main" | "dev";
  ref: string;
  label: string;
  spec: string;
  source: string;
  url: string;
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface OpencodeProbeResult {
  error?: Error & { code?: string } | null;
  status?: number | null;
  signal?: string | null;
  stdout?: string | Buffer;
}

export interface AddPluginResult {
  text: string;
  already: boolean;
}

export function addPluginText(text: string, spec?: string): AddPluginResult;
export function listBackups(file: string): string[];
export function resolveScope(args: string[], opts?: CliOptions): ScopeResolution;
export function resolveRunScope(args: string[], opts?: CliOptions): RunScopeResolution;
export function install(args: string[], opts?: CliOptions): CliResult;
export function uninstall(args: string[], opts?: CliOptions): CliResult;
export function stop(args: string[], opts?: CliOptions): CliResult;
export function start(args: string[], opts?: CliOptions): CliResult;
export function feedback(args: string[], opts?: CliOptions): CliResult;
export function probeOpencodeVersion(v: OpencodeProbeResult): string;
export function opencodeVersionTooOld(text: string | null | undefined): boolean;
export function status(args: string[], opts?: CliOptions): CliResult;
export function readUpdatePrefs(args: string[], opts?: CliOptions): UpdatePrefs;
export function writeUpdatePrefs(args: string[], opts?: CliOptions, prefs?: UpdatePrefs): { file: string; backup: string };
export function compareSemver(a: string, b: string): number;
export function resolveLatestRef(channel: "main" | "dev", opts?: CliOptions): Promise<LatestRef>;
export function update(args: string[], opts?: CliOptions): Promise<CliResult>;
export function setChannel(args: string[], opts?: CliOptions): Promise<CliResult>;
export function setUpdates(args: string[], opts?: CliOptions): CliResult;
export function runCli(argv: string[], opts?: CliOptions): Promise<CliResult>;
export function workFlowConfigPath(projectRoot: string): string;
export function selectionFromConfig(config: Record<string, unknown>, projectRoot: string): WorkFlowSelection;
export function readSelection(projectRoot: string): WorkFlowSelection;
export function applySelection(config: Record<string, unknown>, selection: WorkFlowSelectionInput | null): Record<string, unknown>;
export function describeSelection(selection: WorkFlowSelection, projectRoot?: string): string;
export function parseMenuChoice(value: unknown): string | null;
export function flow(args: string[], opts?: CliOptions): Promise<CliResult>;
export function findings(args: string[], opts?: CliOptions): CliResult;
export function reaCommand(args: string[], opts?: CliOptions): CliResult;

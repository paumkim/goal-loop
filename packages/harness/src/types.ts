/**
 * The harness-provider contract: pure descriptors, no process execution.
 *
 * A provider says how to detect one coding-agent harness, how to build a
 * headless generation command for it, how to read that command's output, how
 * its turn-end hook dialect renders a goal-loop decision, and which files an
 * install writes. Execution lives in run.ts, so every builder/parser here is
 * testable against recorded fixtures without a live binary. See
 * docs/harness-providers.md for the tier model these capabilities encode.
 */
export type HarnessId =
  | "opencode"
  | "claude-code"
  | "codex"
  | "pi"
  | "kilo"
  | "cline"
  | "kiro"
  | "oh-my-pi";

/** What integration depth a harness verifiably supports. False is stated, never implied. */
interface HarnessCapabilities {
  /** Tier A: goal-loop runs in-process (OpenCode plugin, Pi extension). */
  readonly nativeExtension: boolean;
  /** Tier B: a turn-end hook can continue the turn with a reason. */
  readonly stopHook: boolean;
  /** File hooks journal goal state at turn end but cannot continue the turn (Cline TaskStart/TaskComplete). */
  readonly journalHooks: boolean;
  /** Tier C: a headless one-shot generation CLI exists. */
  readonly headless: boolean;
  /** The headless CLI can disable tools (used for the evaluator generation). */
  readonly evaluatorNoTools: boolean;
  /** Headless runs can resume a named session (recorded for a future driver v2; the v1 driver is stateless). */
  readonly sessionResume: boolean;
}

export interface GenerateRequest {
  readonly prompt: string;
  readonly cwd: string;
  readonly model?: string;
  /** True for evaluator generations: request the harness's no-tools mode when it has one. */
  readonly noTools?: boolean;
}

interface GenerateCommand {
  readonly file: string;
  readonly args: readonly string[];
}

/** One hook decision, rendered into the provider's own dialect by renderStopDecision. */
export type StopDecision = { readonly action: "allow" } | { readonly action: "continue"; readonly reason: string };

export type InstallScope = "project" | "global";

/** Absolute roots an install plan is rendered against. `packageDir` is this package's root. */
export interface InstallRoots {
  readonly projectDir: string;
  readonly homeDir: string;
  /** XDG config home (or ~/.config): Kilo's global config lives under kilo/. */
  readonly configDir: string;
  /** `$CODEX_HOME` when set and absolute; Codex reads global hooks/instructions there instead of ~/.codex. */
  readonly codexHome?: string;
  readonly packageDir: string;
}

export type InstallFile =
  | { readonly kind: "write"; readonly path: string; readonly content: string; readonly executable?: boolean }
  | { readonly kind: "copy"; readonly path: string; readonly from: string }
  | { readonly kind: "append-block"; readonly path: string; readonly block: string }
  | { readonly kind: "json-merge"; readonly path: string; readonly value: unknown };

export interface HarnessCompatibilityRequirements {
  /** Lowest CLI version accepted by this provider; omitted means no version floor. */
  readonly minimumVersion?: string;
}

export interface HarnessProvider {
  readonly id: HarnessId;
  readonly displayName: string;
  /** Binary names probed on PATH, first hit wins. */
  readonly binaries: readonly string[];
  /** argv for the version probe (`doctor`). */
  readonly versionArgs: readonly string[];
  /** Optional CLI version requirements used by `doctor` compatibility checks. */
  readonly compatibility?: HarnessCompatibilityRequirements;
  readonly capabilities: HarnessCapabilities;
  /** Project-relative instruction files the shared block merges into (display; installPlan is authoritative). */
  readonly instructionFiles: readonly string[];
  /** One line shown by `harness install` when this provider needs no files of its own. */
  readonly installNote?: string;
  generateCommand(req: GenerateRequest): GenerateCommand;
  /** Final assistant text from a headless run's stdout. Throws on the harness's own error records. */
  parseGenerateOutput(stdout: string): string;
  /** Hook stdout for one stop decision, in this harness's dialect. */
  renderStopDecision(decision: StopDecision): string;
  installPlan(scope: InstallScope, roots: InstallRoots): InstallFile[];
}

export type GenerateFn = (provider: HarnessProvider, req: GenerateRequest) => Promise<string>;

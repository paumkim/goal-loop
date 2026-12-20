/**
 * The `harness` CLI: list/detect/doctor for discovery, install/uninstall
 * for provider files, arm/disarm for hook-mode goals, goal for driver-mode goals,
 * generate for one-off headless runs, and hook as the stdin/stdout entry
 * the installed wrappers call at turn end.
 */
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HarnessProvider, InstallRoots, InstallScope } from "./types.ts";
import { HARNESS_IDS, PROVIDERS, providerById, resolveProvider } from "./registry.ts";
import { detectAll, findOnPath } from "./detect.ts";
import { bindGenerate, formatVersionProbe, probeVersionDetailed } from "./run.ts";
import { applyInstall, removeInstall } from "./install.ts";
import { armState, clearState, DEFAULT_MAX_CONTINUATIONS } from "./state.ts";
import { handleStopHook } from "./hook.ts";
import { DEFAULT_MAX_TURNS, runGoalLoop } from "./driver.ts";
import { kiroAgentConfig } from "./providers/kiro.ts";
import { errorText } from "./errors.ts";
import { evaluateCompatibility } from "./compatibility.ts";

// Mirrors packages/repo-map: --version prints this constant; keep it in sync with package.json (test pins both).
const VERSION = "0.1.0";

export interface CliIo {
  readonly write: (text: string) => void;
  readonly line: (text: string) => void;
  readonly readStdin: () => Promise<string>;
}

const MAX_STDIN_BYTES = 64 * 1024;

const defaultIo: CliIo = {
  write: (text) => process.stdout.write(text),
  line: (text) => process.stdout.write(`${text}\n`),
  readStdin: async () => {
    const chunks: string[] = [];
    let bytes = 0;
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin as AsyncIterable<string>) {
      bytes += Buffer.byteLength(chunk, "utf8");
      if (bytes > MAX_STDIN_BYTES) throw new Error(`stdin exceeds ${MAX_STDIN_BYTES} bytes`);
      chunks.push(chunk);
    }
    return chunks.join("");
  },
};

interface Flags {
  readonly positionals: string[];
  readonly values: Map<string, string>;
  readonly booleans: Set<string>;
}

const VALUE_FLAGS = new Set(["harness", "scope", "dir", "model", "max-turns", "max-continuations"]);
const BOOLEAN_FLAGS = new Set(["dry-run", "json", "no-tools"]);
// Flags only some commands read (usage scopes them per command; a flag no
// command reads would be unknown above). Accepting one elsewhere would
// silently drop the caller's intent, so parseFlags rejects it like the
// sibling CLIs (loop, repo-map) instead of ignoring it.
const FLAG_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  harness: ["doctor", "install", "uninstall", "arm", "disarm", "goal", "generate", "hook"],
  scope: ["install", "uninstall"],
  dir: ["doctor", "install", "uninstall", "arm", "disarm", "goal", "generate", "hook"],
  model: ["goal", "generate"],
  "max-turns": ["goal"],
  "max-continuations": ["arm"],
  "dry-run": ["install", "uninstall"],
  json: ["detect", "doctor"],
  "no-tools": ["generate"],
};
const KNOWN_COMMANDS = new Set(["list", "detect", "doctor", "install", "uninstall", "arm", "disarm", "goal", "generate", "hook"]);
// Commands whose usage takes no positional (arm/goal/generate take free text).
// Accepting one elsewhere would silently drop the caller's intent — a typo'd
// `install junk` installed the auto-detected harness — so reject it like the
// sibling loop CLI instead of ignoring it.
const NO_ARG_COMMANDS = new Set(["list", "detect", "doctor", "install", "uninstall", "disarm", "hook"]);

const formatCommands = (commands: readonly string[]): string =>
  commands.length > 1 ? `${commands.slice(0, -1).join(", ")} and ${commands[commands.length - 1] as string}` : (commands[0] as string);

function parseFlags(argv: string[], command: string | undefined): Flags {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  const seenValueFlags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      // Unknown flags fail loud (like every sibling CLI) instead of silently
      // consuming the next token — a typo'd `--max-turn` neither eats the
      // condition's first word nor falls back to the default cap unnoticed.
      if (!VALUE_FLAGS.has(name) && !BOOLEAN_FLAGS.has(name)) throw new Error(`unknown flag: --${name}`);
      const appliesTo = FLAG_COMMANDS[name];
      if (command !== undefined && appliesTo !== undefined && !appliesTo.includes(command)) {
        throw new Error(`--${name} only applies to ${formatCommands(appliesTo)}`);
      }
      // A repeated valued flag silently last-wins, so a copy-pasted `--harness a --harness b`
      // would act on the second harness with no sign the first was dropped; fail like the
      // sibling CLIs (loop, repo-map) before consuming the repeated value. Booleans stay
      // idempotent: repeating `--json` changes nothing.
      if (VALUE_FLAGS.has(name)) {
        if (seenValueFlags.has(name)) throw new Error(`--${name} given twice`);
        seenValueFlags.add(name);
      }
      if (eq !== -1) {
        if (BOOLEAN_FLAGS.has(name)) throw new Error(`--${name} does not take a value`);
        const value = arg.slice(eq + 1);
        if (value.trim() === "" || value.startsWith("--")) throw new Error(`--${name} needs a value`);
        values.set(name, value);
      } else if (BOOLEAN_FLAGS.has(name)) booleans.add(name);
      else {
        // Absent, blank, or flag-shaped value: consuming the next flag as this
        // flag's value would silently drop it (`--model --no-tools` ran generate
        // with tools, a trailing `--dir` resolved "" to the cwd); fail like the
        // sibling CLIs (loop, repo-map, local-context). Single-dash values
        // (negative numbers) still pass and numeric validation rejects them.
        const value = argv[++i];
        if (value === undefined || value.trim() === "" || value.startsWith("--")) throw new Error(`--${name} needs a value`);
        values.set(name, value);
      }
    } else positionals.push(arg);
  }
  if (command !== undefined && NO_ARG_COMMANDS.has(command) && positionals.length > 0) throw new Error(`${command} takes no arguments`);
  return { positionals, values, booleans };
}

function packageDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

function rootsFor(dir: string): InstallRoots {
  const homeDir = process.env.HOME ?? homedir();
  const codexHome = process.env.CODEX_HOME;
  return {
    projectDir: resolve(dir),
    homeDir,
    configDir: process.env.XDG_CONFIG_HOME ?? join(homeDir, ".config"),
    // Non-absolute CODEX_HOME is ignored (XDG spec posture, mirroring bin/goal-loop.mjs), never resolved against CWD.
    ...(codexHome && isAbsolute(codexHome) ? { codexHome: resolve(codexHome) } : {}),
    packageDir: packageDir(),
  };
}

function tierLabel(provider: HarnessProvider): string {
  const tiers: string[] = [];
  if (provider.capabilities.nativeExtension) tiers.push("A");
  if (provider.capabilities.stopHook) tiers.push("B");
  if (provider.capabilities.headless) tiers.push("C");
  return tiers.length > 0 ? tiers.join("+") : "-";
}

const USAGE = `usage: harness <list|detect|doctor|install|uninstall|arm|disarm|goal|generate|hook> [options]
  --harness <id>          ${HARNESS_IDS.join(" | ")} (not list or detect)
  --scope <project|global>  install/uninstall scope (default project)
  --dir <path>            working directory (default cwd; not list or detect)
  --model <model>         model override for headless generations (goal and generate)
  --max-turns <n>         driver turn cap (goal only, default ${DEFAULT_MAX_TURNS})
  --max-continuations <n> hook continuation cap (arm only, default ${DEFAULT_MAX_CONTINUATIONS})
  --dry-run               install/uninstall: report without writing
  --json                  machine-readable output (detect/doctor)
  --no-tools              generate: request the harness no-tools mode
  -h, --help, help        print this usage and exit (must be the only argument)
  --version, version      print the version and exit (must be the only argument)`;

export async function main(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if ((command === "-h" || command === "--help" || command === "help") && rest.length > 0) throw new Error("-h/--help must be the only argument");
    if ((command === "--version" || command === "version") && rest.length > 0) throw new Error("--version must be the only argument");
    if (command === "--version" || command === "version") {
      io.line(`harness ${VERSION}`);
      return 0;
    }
    // Unknown/help commands keep the usage path; only a known command scopes flags.
    const flags = parseFlags(rest, command !== undefined && KNOWN_COMMANDS.has(command) ? command : undefined);
    const dir = flags.values.get("dir") ?? process.cwd();
    const json = flags.booleans.has("json");
    switch (command) {
      case "list": {
        const detections = detectAll(PROVIDERS);
        for (const provider of PROVIDERS) {
          io.line(`${provider.id.padEnd(12)} tier ${tierLabel(provider).padEnd(4)} ${provider.displayName}  [${detections.find((d) => d.id === provider.id)?.found ? "found" : "missing"}]`);
        }
        return 0;
      }
      case "detect": {
        const detections = detectAll(PROVIDERS);
        if (json) io.line(JSON.stringify(detections, null, 2));
        else for (const d of detections) io.line(`${d.id}: ${d.found ? `found (${d.binary})` : "not on PATH"}${d.configHints.length > 0 ? ` config hints: ${d.configHints.join(", ")}` : ""}`);
        return 0;
      }
      case "doctor": {
        const only = flags.values.get("harness");
        const providers = only ? [providerById(only)] : [...PROVIDERS];
        const report: Array<Record<string, unknown>> = [];
        let selectedCompatible = false;
        for (const provider of providers) {
          const [detection] = detectAll([provider]);
          const probe = detection?.found ? await probeVersionDetailed(provider, dir, detection.binary) : undefined;
          const version = probe ? formatVersionProbe(probe) : undefined;
          const compatibility = evaluateCompatibility(provider, detection?.found ?? false, probe);
          if (only) selectedCompatible = compatibility.status === "compatible";
          report.push({ id: provider.id, found: detection?.found ?? false, ...(detection?.binary ? { binary: detection.binary } : {}), ...(version ? { version } : {}), tiers: tierLabel(provider), compatibility });
          if (!json) {
            io.line(`${provider.id}: ${detection?.found ? `ok (${version})` : "not on PATH"} — compatibility: ${compatibility.status}${provider.installNote ? ` — ${provider.installNote}` : ""}`);
            for (const check of compatibility.checks) {
              io.line(`  ${check.name}: ${check.status} — ${check.message}`);
              if (check.remediation) io.line(`    remediation: ${check.remediation}`);
            }
          }
        }
        const bun = findOnPath("bun");
        report.push({ id: "bun", found: bun !== undefined, ...(bun ? { binary: bun } : {}) });
        if (!json) io.line(`bun: ${bun ? `ok (${bun})` : "not on PATH (required for hook mode and this CLI)"}`);
        else io.line(JSON.stringify(report, null, 2));
        if (only && !selectedCompatible) return 1;
        return 0;
      }
      case "install":
      case "uninstall": {
        const provider = providerById(flags.values.get("harness") ?? resolveProvider(undefined).provider.id);
        const scope = (flags.values.get("scope") ?? "project") as InstallScope;
        if (scope !== "project" && scope !== "global") throw new Error(`--scope must be project or global, got "${scope}"`);
        const roots = rootsFor(dir);
        const plan = provider.installPlan(scope, roots);
        if (plan.length === 0) {
          io.line(provider.installNote ?? `${provider.id}: nothing to install`);
          return 0;
        }
        const opts = {
          packageDir: packageDir(),
          dryRun: flags.booleans.has("dry-run"),
          projectRoot: scope === "project" ? roots.projectDir : undefined,
        };
        const results = command === "install" ? applyInstall(plan, opts) : removeInstall(plan, opts);
        for (const r of results) io.line(`${r.action.padEnd(14)} ${r.kind.padEnd(12)} ${r.path}`);
        if (provider.installNote) io.line(`note: ${provider.installNote}`);
        if (provider.id === "kiro" && command === "install") io.line(`note: select the agent with \`kiro-cli chat --agent goal-loop\` (validate: kiro-cli agent validate --path <file>)`);
        return 0;
      }
      case "arm": {
        const explicit = flags.values.get("harness");
        const provider = explicit ? providerById(explicit) : resolveProvider(undefined).provider;
        if (!provider.capabilities.stopHook && !provider.capabilities.journalHooks) throw new Error(`${provider.id} has no stop-hook tier; use \`harness goal --harness ${provider.id}\` (driver)${provider.id === "pi" ? " or the /goal extension command" : ""}`);
        const condition = flags.positionals.join(" ").trim();
        if (!condition) throw new Error("arm needs a condition: harness arm --harness <id> \"<condition>\"");
        const maxRaw = flags.values.get("max-continuations");
        const max = maxRaw === undefined ? DEFAULT_MAX_CONTINUATIONS : Number(maxRaw);
        // Like --max-turns below: a bad cap fails loud instead of silently arming the default.
        if (!Number.isFinite(max) || max < 1) throw new Error(`--max-continuations must be a positive number, got "${maxRaw}"`);
        armState(resolve(dir), provider.id, condition, Math.floor(max), Date.now);
        io.line(`armed ${provider.id} goal: ${condition}`);
        if (provider.capabilities.journalHooks && !provider.capabilities.stopHook) io.line(`note: ${provider.id} hooks journal goal state only; they cannot continue a finished run — use \`harness goal --harness ${provider.id}\` (driver) to continue it`);
        return 0;
      }
      case "disarm": {
        const explicit = flags.values.get("harness");
        const provider = explicit ? providerById(explicit) : resolveProvider(undefined).provider;
        if (!provider.capabilities.stopHook && !provider.capabilities.journalHooks) throw new Error(`${provider.id} has no stop-hook tier to disarm${provider.id === "pi" ? "; use /goal clear" : ""}`);
        // clearState removes both the canonical and pre-rename state files and tolerates a missing goal.
        clearState(resolve(dir), provider.id);
        io.line(`disarmed ${provider.id} goal`);
        return 0;
      }
      case "goal": {
        const explicit = flags.values.get("harness");
        const provider = explicit ? providerById(explicit) : resolveProvider(undefined).provider;
        const condition = flags.positionals.join(" ").trim();
        if (!condition) throw new Error("goal needs a condition: harness goal --harness <id> \"<condition>\"");
        if (!provider.capabilities.headless) throw new Error(provider.installNote ?? `${provider.id} has no headless tier`);
        const turnsRaw = flags.values.get("max-turns");
        const maxTurns = turnsRaw === undefined ? undefined : Number(turnsRaw);
        // NaN would run zero turns and Infinity would run without a bound; the driver clamps too.
        if (maxTurns !== undefined && (!Number.isFinite(maxTurns) || maxTurns < 1)) throw new Error(`--max-turns must be a positive number, got "${turnsRaw}"`);
        const outcome = await runGoalLoop({
          provider,
          cwd: resolve(dir),
          condition,
          ...(maxTurns === undefined ? {} : { maxTurns }),
          ...(flags.values.get("model") ? { model: flags.values.get("model") } : {}),
          generate: bindGenerate(),
          onTurn: (turn, _text, reason) => io.line(`turn ${turn}: ${reason}`),
        });
        io.line(JSON.stringify(outcome));
        return outcome.status === "met" ? 0 : 1;
      }
      case "generate": {
        const explicit = flags.values.get("harness");
        const provider = explicit ? providerById(explicit) : resolveProvider(undefined).provider;
        const prompt = flags.positionals.join(" ").trim();
        if (!prompt) throw new Error("generate needs a prompt");
        // Explicit --no-tools on a prompt-only harness would be silently dropped; fail loud instead.
        // Internal evaluator generations (driver/hook) still send noTools and run prompt-only, per types.ts.
        if (flags.booleans.has("no-tools") && !provider.capabilities.evaluatorNoTools) throw new Error(`--no-tools has no effect for ${provider.id}: prompt-only (no tool-disable flag)`);
        const text = await bindGenerate()(provider, {
          prompt,
          cwd: resolve(dir),
          ...(flags.values.get("model") ? { model: flags.values.get("model") } : {}),
          noTools: flags.booleans.has("no-tools"),
        });
        io.write(text.endsWith("\n") ? text : `${text}\n`);
        return 0;
      }
      case "hook": {
        const explicit = flags.values.get("harness");
        const provider = explicit ? providerById(explicit) : resolveProvider(undefined).provider;
        const stdinText = await io.readStdin();
        const result = await handleStopHook({ provider, dir: resolve(dir), stdinText, deps: { generate: bindGenerate() } });
        io.write(result.stdout);
        return 0;
      }
      case undefined:
      case "help":
      case "-h":
      case "--help":
        io.line(USAGE);
        return 0;
      default:
        io.line(`unknown command "${command}"\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    io.line(`harness: ${errorText(error)}`);
    return 2;
  }
}

// `kiroAgentConfig` is re-exported for tests that validate the installed agent shape.
export { kiroAgentConfig };

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

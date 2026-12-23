import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { main, type CliIo } from "../src/cli.ts";
import { resolveConfigDir, resolveHomeDir } from "../src/user-roots.ts";

let dir = "";
const savedCwd = process.cwd();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-cli-"));
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(savedCwd);
  rmSync(dir, { recursive: true, force: true });
});

function capture(stdinText = ""): { io: CliIo; out: string[] } {
  const out: string[] = [];
  return {
    out,
    io: {
      write: (text) => out.push(text),
      line: (text) => out.push(`${text}\n`),
      readStdin: async () => stdinText,
    },
  };
}

/** Put one fake provider binary on PATH for the duration of `fn`, so CLI dispatch can run for real. */
async function withFakeBin(name: string, script: string, fn: () => Promise<void>): Promise<void> {
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  const binary = join(binDir, name);
  writeFileSync(binary, `#!/bin/sh\n${script}\n`);
  chmodSync(binary, 0o755);
  const savedPath = process.env.PATH;
  process.env.PATH = savedPath === undefined ? binDir : `${binDir}:${savedPath}`;
  try {
    await fn();
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }
}

describe("cli", () => {
  test("list shows all eight harness ids with tiers", async () => {
    const { io, out } = capture();
    expect(await main(["list"], io)).toBe(0);
    const text = out.join("");
    for (const id of ["opencode", "claude-code", "codex", "pi", "kilo", "cline", "kiro", "oh-my-pi"]) expect(text).toContain(id);
    expect(text).toContain("tier A");
  });

  test("--version and version print the package version; extra arguments exit 2", async () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string };
    for (const argv of [["--version"], ["version"]]) {
      const { io, out } = capture();
      expect(await main(argv, io)).toBe(0);
      expect(out.join("")).toContain(`harness ${pkg.version}`);
    }
    const extra = capture();
    expect(await main(["--version", "extra"], extra.io)).toBe(2);
    expect(extra.out.join("")).toContain("--version must be the only argument");
  });

  test("unknown harness id exits 2 naming valid ids", async () => {
    const { io, out } = capture();
    expect(await main(["install", "--harness", "aider"], io)).toBe(2);
    expect(out.join("")).toContain('unknown harness "aider"');
  });

  test("install --harness opencode explains the plugin installer owns it", async () => {
    const { io, out } = capture();
    expect(await main(["install", "--harness", "opencode"], io)).toBe(0);
    expect(out.join("")).toContain("bin/goal-loop.mjs");
  });

  test("project install rejects symlinked parents and dangling leaves", async () => {
    for (const variant of ["parent", "leaf"] as const) {
      const project = join(dir, variant);
      const outside = join(dir, `${variant}-outside`);
      mkdirSync(project, { recursive: true });
      mkdirSync(outside, { recursive: true });
      if (variant === "parent") {
        symlinkSync(outside, join(project, ".claude"));
      } else {
        mkdirSync(join(project, ".claude"), { recursive: true });
        symlinkSync(join(outside, "settings.json"), join(project, ".claude", "settings.json"));
      }
      const cap = capture();

      expect(await main(["install", "--harness", "claude-code", "--dir", project], cap.io)).toBe(2);
      expect(cap.out.join("")).toContain("project path");
      expect(existsSync(join(outside, "settings.json"))).toBe(false);
      expect(existsSync(join(project, "CLAUDE.md"))).toBe(false);
    }
  });

  test("user roots trim HOME and ignore a relative XDG_CONFIG_HOME", () => {
    expect(resolveHomeDir({ HOME: "  /home/u  " })).toBe("/home/u");
    expect(resolveHomeDir({ HOME: "   " })).toBe(homedir());
    expect(resolveConfigDir("/home/u", { XDG_CONFIG_HOME: "relative/xdg" })).toBe("/home/u/.config");
    expect(resolveConfigDir("/home/u", { XDG_CONFIG_HOME: "/xdg" })).toBe("/xdg");
    expect(resolveConfigDir("/home/u", {})).toBe("/home/u/.config");
  });
  test("global install keeps relative XDG_CONFIG_HOME and blank HOME from resolving against the CWD", async () => {
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const savedHome = process.env.HOME;
    const savedXdg = process.env.XDG_CONFIG_HOME;
    process.env.HOME = `  ${home}  `;
    process.env.XDG_CONFIG_HOME = "relative/xdg";
    try {
      const { io } = capture();
      expect(await main(["install", "--harness", "kilo", "--scope", "global"], io)).toBe(0);
      const installed = join(home, ".config", "kilo", "AGENTS.md");
      expect(existsSync(installed)).toBe(true);
      expect(existsSync(join(dir, "relative"))).toBe(false);
      expect(await main(["uninstall", "--harness", "kilo", "--scope", "global"], io)).toBe(0);
      expect(readFileSync(installed, "utf8")).toBe("");
    } finally {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
      if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = savedXdg;
    }
  });
  test("install --harness oh-my-pi merges instructions and reports the family-inferred note", async () => {
    const { io, out } = capture();
    expect(await main(["install", "--harness", "oh-my-pi"], io)).toBe(0);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(true);
    expect(out.join("")).toContain("Pi-family");
  });

  test("arm refuses harnesses without a stop-hook tier", async () => {
    const { io, out } = capture();
    expect(await main(["arm", "--harness", "kilo", "some goal"], io)).toBe(2);
    expect(out.join("")).toContain("no stop-hook tier");
  });

  test("arm without --harness auto-detects the first harness on PATH (README promise)", async () => {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "claude"), "#!/bin/sh\n");
    chmodSync(join(binDir, "claude"), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const cap = capture();
      expect(await main(["arm", "tests pass"], cap.io)).toBe(0);
      expect(cap.out.join("")).toContain("armed claude-code goal: tests pass");
      const state = JSON.parse(readFileSync(join(dir, ".goal-loop", "harness", "claude-code-state.json"), "utf8")) as Record<string, unknown>;
      expect(state.condition).toBe("tests pass");
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  test("arm without --harness refuses a detected harness with no stop-hook tier instead of unknown harness \"\"", async () => {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "opencode"), "#!/bin/sh\n");
    chmodSync(join(binDir, "opencode"), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const cap = capture();
      expect(await main(["arm", "tests pass"], cap.io)).toBe(2);
      const text = cap.out.join("");
      expect(text).toContain("opencode has no stop-hook tier");
      expect(text).not.toContain('unknown harness ""');
      expect(existsSync(join(dir, ".goal-loop"))).toBe(false);
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  test("hook without --harness auto-detects the first harness on PATH (README promise)", async () => {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "claude"), "#!/bin/sh\n");
    chmodSync(join(binDir, "claude"), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const cap = capture(JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "done", session_id: "s1" }));
      expect(await main(["hook"], cap.io)).toBe(0);
      // No armed state: the auto-detected claude-code provider allows in its own dialect.
      expect(cap.out.join("")).toBe("{}");
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  test("hook without --harness and nothing detected refuses instead of unknown harness \"\"", async () => {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const savedPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const cap = capture("{}");
      expect(await main(["hook"], cap.io)).toBe(2);
      const text = cap.out.join("");
      expect(text).toContain("no harness detected on PATH");
      expect(text).not.toContain('unknown harness ""');
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  test("arm + hook round-trip through the CLI io", async () => {
    const armCap = capture();
    expect(await main(["arm", "--harness", "claude-code", "tests pass"], armCap.io)).toBe(0);
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop", "harness", "claude-code-state.json"), "utf8")) as Record<string, unknown>;
    expect(state.condition).toBe("tests pass");
    expect(existsSync(join(dir, ".goal-loop", "harness", "claude-code-state.json"))).toBe(true);
  });

  test("disarm clears canonical and legacy state and is idempotent", async () => {
    const armCap = capture();
    expect(await main(["arm", "--harness", "claude-code", "tests pass"], armCap.io)).toBe(0);
    // A goal armed before the state rename lives only under the legacy name; disarm must clear that too.
    renameSync(join(dir, ".goal-loop", "harness", "claude-code-state.json"), join(dir, ".goal-loop", "harness", "claude-code.json"));
    const cap = capture();
    expect(await main(["disarm", "--harness", "claude-code"], cap.io)).toBe(0);
    expect(cap.out.join("")).toContain("disarmed claude-code goal");
    expect(existsSync(join(dir, ".goal-loop", "harness", "claude-code-state.json"))).toBe(false);
    expect(existsSync(join(dir, ".goal-loop", "harness", "claude-code.json"))).toBe(false);
    const again = capture();
    expect(await main(["disarm", "--harness", "claude-code"], again.io)).toBe(0);
    expect(again.out.join("")).toContain("disarmed claude-code goal");
  });

  test("disarm surfaces a state removal failure without claiming success", async () => {
    const statePath = join(dir, ".goal-loop", "harness", "claude-code-state.json");
    mkdirSync(statePath, { recursive: true });
    const cap = capture();
    expect(await main(["disarm", "--harness", "claude-code"], cap.io)).toBe(2);
    expect(cap.out.join("")).toContain("harness:");
    expect(cap.out.join("")).not.toContain("disarmed claude-code goal");
    expect(existsSync(statePath)).toBe(true);
  });

  test("arm and disarm reject a symlinked harness state directory", async () => {
    const project = join(dir, "project");
    const outside = join(dir, "outside");
    const outsideState = join(outside, "claude-code-state.json");
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(project, ".goal-loop", "harness"));
    writeFileSync(outsideState, "keep");

    const arm = capture();
    expect(await main(["arm", "--harness", "claude-code", "--dir", project, "tests pass"], arm.io)).toBe(2);
    expect(arm.out.join("")).toContain("project path");
    const disarm = capture();
    expect(await main(["disarm", "--harness", "claude-code", "--dir", project], disarm.io)).toBe(2);
    expect(disarm.out.join("")).toContain("project path");
    expect(readFileSync(outsideState, "utf8")).toBe("keep");
  });

  test("arm/disarm accept cline journal hooks and say they cannot continue a run", async () => {
    const armCap = capture();
    expect(await main(["arm", "--harness", "cline", "tests pass"], armCap.io)).toBe(0);
    const text = armCap.out.join("");
    expect(text).toContain("armed cline goal: tests pass");
    expect(text).toContain("journal goal state only");
    expect(text).toContain("harness goal --harness cline");
    const statePath = join(dir, ".goal-loop", "harness", "cline-state.json");
    expect(existsSync(statePath)).toBe(true);
    expect((JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>).condition).toBe("tests pass");
    const cap = capture();
    expect(await main(["disarm", "--harness", "cline"], cap.io)).toBe(0);
    expect(cap.out.join("")).toContain("disarmed cline goal");
    expect(existsSync(statePath)).toBe(false);
  });

  test("disarm refuses harnesses without a stop-hook tier", async () => {
    const kilo = capture();
    expect(await main(["disarm", "--harness", "kilo"], kilo.io)).toBe(2);
    expect(kilo.out.join("")).toContain("kilo has no stop-hook tier to disarm");
    const pi = capture();
    expect(await main(["disarm", "--harness", "pi"], pi.io)).toBe(2);
    expect(pi.out.join("")).toContain("pi has no stop-hook tier to disarm; use /goal clear");
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false);
  });

  test("disarm without --harness auto-detects the first harness on PATH", async () => {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "claude"), "#!/bin/sh\n");
    chmodSync(join(binDir, "claude"), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const armCap = capture();
      expect(await main(["arm", "tests pass"], armCap.io)).toBe(0);
      const cap = capture();
      expect(await main(["disarm"], cap.io)).toBe(0);
      expect(cap.out.join("")).toContain("disarmed claude-code goal");
      expect(existsSync(join(dir, ".goal-loop", "harness", "claude-code-state.json"))).toBe(false);
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  test("unknown flag exits 2 naming the flag instead of silently defaulting", async () => {
    const { io, out } = capture();
    // A typo'd --max-turn must not fall back to the default turn cap.
    expect(await main(["goal", "--harness", "kilo", "--max-turn", "3", "fix the parser"], io)).toBe(2);
    expect(out.join("")).toContain("unknown flag: --max-turn");
  });

  test("unknown flag does not swallow the next positional", async () => {
    const { io, out } = capture();
    expect(await main(["goal", "--harness", "kilo", "--jsonn", "fix bug"], io)).toBe(2);
    const text = out.join("");
    expect(text).toContain("unknown flag: --jsonn");
    expect(text).not.toContain("goal needs a condition");
  });

  test("unknown --flag=value and --boolean=value exit 2", async () => {
    const unknown = capture();
    expect(await main(["detect", "--jsonn=true"], unknown.io)).toBe(2);
    expect(unknown.out.join("")).toContain("unknown flag: --jsonn");
    const booleanValue = capture();
    expect(await main(["detect", "--json=true"], booleanValue.io)).toBe(2);
    expect(booleanValue.out.join("")).toContain("--json does not take a value");
  });

  test("a flag that only applies to another command fails instead of being silently dropped", async () => {
    const cases: Array<[string[], string]> = [
      [["list", "--json"], "--json only applies to detect and doctor"],
      [["list", "--dir", "."], "--dir only applies to doctor, install, uninstall, arm, disarm, goal, generate and hook"],
      [["detect", "--harness", "pi"], "--harness only applies to doctor, install, uninstall, arm, disarm, goal, generate and hook"],
      [["detect", "--dry-run"], "--dry-run only applies to install and uninstall"],
      [["detect", "--no-tools"], "--no-tools only applies to generate"],
      [["doctor", "--model", "some-model"], "--model only applies to goal and generate"],
      [["install", "--harness", "oh-my-pi", "--json"], "--json only applies to detect and doctor"],
      [["arm", "--harness", "claude-code", "--max-turns", "3", "tests pass"], "--max-turns only applies to goal"],
      [["goal", "--harness", "kilo", "--max-continuations", "3", "fix it"], "--max-continuations only applies to arm"],
      [["generate", "--harness", "kilo", "--scope", "global", "prompt"], "--scope only applies to install and uninstall"],
    ];
    for (const [args, message] of cases) {
      const { io, out } = capture();
      expect(await main(args, io)).toBe(2);
      expect(out.join("")).toContain(message);
    }
    // Rejected invocations must not have armed state or installed files.
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  });

  test("generate --no-tools fails loud for prompt-only harnesses instead of being silently dropped", async () => {
    for (const id of ["opencode", "cline", "kilo", "kiro"]) {
      const { io, out } = capture();
      expect(await main(["generate", "--harness", id, "--no-tools", "prompt"], io)).toBe(2);
      const text = out.join("");
      expect(text).toContain(`--no-tools has no effect for ${id}`);
      expect(text).toContain("prompt-only (no tool-disable flag)");
    }
  });

  test("a positional on a no-argument command fails instead of being silently dropped", async () => {
    const cases: Array<[string[], string]> = [
      [["list", "junk"], "list takes no arguments"],
      [["detect", "junk"], "detect takes no arguments"],
      [["doctor", "--harness", "pi", "junk"], "doctor takes no arguments"],
      [["install", "--harness", "oh-my-pi", "junk"], "install takes no arguments"],
      [["uninstall", "--harness", "oh-my-pi", "junk"], "uninstall takes no arguments"],
      [["disarm", "--harness", "claude-code", "junk"], "disarm takes no arguments"],
      [["hook", "--harness", "claude-code", "junk"], "hook takes no arguments"],
    ];
    for (const [args, message] of cases) {
      const { io, out } = capture();
      expect(await main(args, io)).toBe(2);
      expect(out.join("")).toContain(message);
    }
    // Rejected at parse time: the typo'd install intent neither installed files nor armed state.
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false);
  });

  test("a repeated valued flag fails instead of silently last-wins (space, = and mixed forms)", async () => {
    const cases: Array<[string[], string]> = [
      [["doctor", "--harness", "pi", "--harness", "kilo"], "--harness given twice"],
      [["doctor", "--harness=pi", "--harness=kilo"], "--harness given twice"],
      [["doctor", "--harness", "pi", "--harness=kilo"], "--harness given twice"],
      [["doctor", "--dir", ".", "--dir", "."], "--dir given twice"],
      [["goal", "--harness", "kilo", "--max-turns", "3", "--max-turns", "9", "condition"], "--max-turns given twice"],
    ];
    for (const [args, message] of cases) {
      const { io, out } = capture();
      expect(await main(args, io)).toBe(2);
      expect(out.join("")).toContain(message);
    }
    // Rejected before any command body runs: no doctor report, no armed state.
    const doctor = capture();
    expect(await main(["doctor", "--harness", "pi", "--harness", "oh-my-pi"], doctor.io)).toBe(2);
    expect(doctor.out.join("")).not.toContain("pi:");
    expect(doctor.out.join("")).not.toContain("oh-my-pi:");
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false);
    // Boolean flags stay idempotent: repeating --json changes nothing.
    const repeated = capture();
    expect(await main(["detect", "--json", "--json"], repeated.io)).toBe(0);
  });

  test("a valued flag with a missing, empty, or flag-shaped value fails instead of consuming the next flag", async () => {
    const cases: Array<[string[], string]> = [
      // --no-tools must not be swallowed as the model (generate would silently run with tools).
      [["generate", "--harness", "kilo", "--model", "--no-tools", "prompt"], "--model needs a value"],
      [["generate", "--harness", "kilo", "--model", "--bogus", "prompt"], "--model needs a value"],
      [["generate", "--harness", "kilo", "--model=--no-tools", "prompt"], "--model needs a value"],
      [["doctor", "--harness", "pi", "--dir"], "--dir needs a value"],
      [["doctor", "--harness="], "--harness needs a value"],
      [["doctor", "--harness", ""], "--harness needs a value"],
      [["doctor", "--harness", " "], "--harness needs a value"],
      [["doctor", "--harness=  "], "--harness needs a value"],
      [["generate", "--harness", "kilo", "--model", " ", "prompt"], "--model needs a value"],
      [["doctor", "--harness", "pi", "--dir", " "], "--dir needs a value"],
      [["install", "--harness", "oh-my-pi", "--scope="], "--scope needs a value"],
    ];
    for (const [args, message] of cases) {
      const { io, out } = capture();
      expect(await main(args, io)).toBe(2);
      expect(out.join("")).toContain(message);
    }
    // Rejected at parse time: no command body ran, so nothing was armed or installed.
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  });

  test("arm rejects an unusable --max-continuations instead of silently defaulting", async () => {
    for (const bad of ["abc", "0", "-1"]) {
      const { io, out } = capture();
      expect(await main(["arm", "--harness", "claude-code", "tests pass", "--max-continuations", bad], io)).toBe(2);
      expect(out.join("")).toContain(`--max-continuations must be a positive number, got "${bad}"`);
    }
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false);
    const ok = capture();
    expect(await main(["arm", "--harness", "claude-code", "tests pass", "--max-continuations", "3"], ok.io)).toBe(0);
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop", "harness", "claude-code-state.json"), "utf8")) as Record<string, unknown>;
    expect(state.maxContinuations).toBe(3);
  });

  test("help scopes each flag to the commands that read it", async () => {
    const { io, out } = capture();
    expect(await main(["--help"], io)).toBe(0);
    const text = out.join("");
    expect(text).toContain("--max-turns <n>         driver turn cap (goal only");
    expect(text).toContain("hook continuation cap (arm only");
    expect(text).toContain("--model <model>         model override for headless generations (goal and generate)");
    expect(text).toContain("--dir <path>            working directory (default cwd; not list or detect)");
  });

  test("--help, -h, and help must be the only argument", async () => {
    for (const args of [["--help", "extra"], ["-h", "extra"], ["help", "extra"], ["--help", "--json"]]) {
      const { io, out } = capture();
      expect(await main(args, io)).toBe(2);
      expect(out.join("")).toContain("-h/--help must be the only argument");
    }
    const { io, out } = capture();
    expect(await main(["-h"], io)).toBe(0);
    expect(out.join("")).toContain("-h, --help");
    expect(out.join("")).toContain("must be the only argument");
    const bare = capture();
    expect(await main(["help"], bare.io)).toBe(0);
    expect(bare.out.join("")).toContain("-h, --help, help");
  });

  test("goal rejects an unusable --max-turns before generating", async () => {
    for (const bad of ["abc", "0"]) {
      const { io, out } = capture();
      expect(await main(["goal", "--harness", "kilo", "condition", "--max-turns", bad], io)).toBe(2);
      expect(out.join("")).toContain(`--max-turns must be a positive number, got "${bad}"`);
    }
  });

  test("generate runs the headless command and writes the parsed text", async () => {
    writeFileSync(join(dir, "provider-out.json"), `${JSON.stringify({ type: "text", part: { type: "text", text: "hello from kilo" } })}\n`);
    await withFakeBin("kilo", "cat provider-out.json", async () => {
      const { io, out } = capture();
      expect(await main(["generate", "--harness", "kilo", "say hello"], io)).toBe(0);
      expect(out.join("")).toBe("hello from kilo\n");
    });
  });

  test("goal drives worker and evaluator generations and exits 0 on a met verdict", async () => {
    const reply = JSON.stringify({ verdict: "met", reason: "condition satisfied" });
    writeFileSync(join(dir, "provider-out.json"), `${JSON.stringify({ type: "text", part: { type: "text", text: reply } })}\n`);
    await withFakeBin("kilo", "cat provider-out.json", async () => {
      const { io, out } = capture();
      expect(await main(["goal", "--harness", "kilo", "the condition"], io)).toBe(0);
      const text = out.join("");
      expect(text).toContain("turn 1: condition satisfied");
      expect(text).toContain('"status":"met"');
      expect(text).toContain('"turns":1');
    });
  });

  test("unknown command prints usage and exits 2", async () => {
    const { io, out } = capture();
    expect(await main(["bogus"], io)).toBe(2);
    expect(out.join("")).toContain('unknown command "bogus"');
  });

  test("hook reads stdin through the default io in a real process", () => {
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const run = Bun.spawnSync({
      cmd: [process.execPath, cli, "hook", "--harness", "claude-code"],
      stdin: new TextEncoder().encode("{}"),
      cwd: dir,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toBe("{}");
  });

  test("the shipped bin wrapper reaches the CLI entry with piped stdin", () => {
    const wrapper = join(import.meta.dir, "..", "bin", "harness.mjs");
    const run = Bun.spawnSync({
      cmd: [process.execPath, wrapper, "hook", "--harness", "claude-code"],
      stdin: new TextEncoder().encode("{}"),
      cwd: dir,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toBe("{}");
  });

  test("detect --json emits the eight detections", async () => {
    const { io, out } = capture();
    expect(await main(["detect", "--json"], io)).toBe(0);
    const parsed = JSON.parse(out.join("")) as Array<{ id: string }>;
    expect(parsed).toHaveLength(8);
  });

  test("doctor --harness oh-my-pi reports not on PATH and exits 1", async () => {
    const { io, out } = capture();
    expect(await main(["doctor", "--harness", "oh-my-pi"], io)).toBe(1);
    expect(out.join("")).toContain("oh-my-pi: not on PATH");
  });

  test("doctor probes the detected binary when only the second declared name is on PATH", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "harness-doctor-bin-"));
    const savedPath = process.env.PATH;
    try {
      const installed = join(binDir, "oh-my-pi");
      writeFileSync(installed, "#!/bin/sh\necho 'oh-my-pi 9.9.9'\n");
      chmodSync(installed, 0o755);
      process.env.PATH = binDir;
      const { io, out } = capture();
      expect(await main(["doctor", "--harness", "oh-my-pi", "--json"], io)).toBe(0);
      const report = JSON.parse(out.join("")) as Array<Record<string, unknown>>;
      expect(report[0]).toMatchObject({ id: "oh-my-pi", found: true, binary: installed, version: "oh-my-pi 9.9.9" });
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      rmSync(binDir, { recursive: true, force: true });
    }
  });

  test("doctor reports OpenCode compatibility in human and JSON output with selected exit codes", async () => {
    const cases = [
      { script: "echo 'opencode 2.0.29'", exitCode: 0, status: "compatible" },
      { script: "echo 'opencode 2.0.28'", exitCode: 1, status: "incompatible" },
      { script: "echo 'opencode not-a-version'", exitCode: 1, status: "unknown" },
      { script: "echo 'opencode 2.5.1'; exit 1", exitCode: 1, status: "unknown" },
    ] as const;
    for (const item of cases) {
      await withFakeBin("opencode", item.script, async () => {
        const human = capture();
        expect(await main(["doctor", "--harness", "opencode"], human.io)).toBe(item.exitCode);
        const humanText = human.out.join("");
        expect(humanText).toContain(`compatibility: ${item.status}`);
        expect(humanText).toContain("  binary:");
        expect(humanText).toContain("  version-probe:");
        if (item.status === "incompatible") expect(humanText).toContain("Upgrade opencode to >=2.0.29.");

        const machine = capture();
        expect(await main(["doctor", "--harness", "opencode", "--json"], machine.io)).toBe(item.exitCode);
        const report = JSON.parse(machine.out.join("")) as Array<{
          id: string;
          found: boolean;
          compatibility: { status: string; checks: Array<{ name: string; status: string; remediation?: string }> };
        }>;
        const entry = report[0];
        expect(entry).toMatchObject({ id: "opencode", found: true, compatibility: { status: item.status } });
        expect(entry?.compatibility.checks.map((check) => check.name)).toContain("minimum-version");
      });
    }
  });

  test("doctor reports a missing OpenCode binary as incompatible in human and JSON output", async () => {
    const emptyBin = join(dir, "empty-bin");
    mkdirSync(emptyBin, { recursive: true });
    const savedPath = process.env.PATH;
    process.env.PATH = emptyBin;
    try {
      const human = capture();
      expect(await main(["doctor", "--harness", "opencode"], human.io)).toBe(1);
      expect(human.out.join("")).toContain("opencode: not on PATH");
      expect(human.out.join("")).toContain("  binary: fail");

      const machine = capture();
      expect(await main(["doctor", "--harness", "opencode", "--json"], machine.io)).toBe(1);
      const report = JSON.parse(machine.out.join("")) as Array<{
        id: string;
        found: boolean;
        compatibility: { status: string; checks: Array<{ name: string; status: string }> };
      }>;
      expect(report[0]).toMatchObject({ id: "opencode", found: false, compatibility: { status: "incompatible" } });
      expect(report[0]?.compatibility.checks.find((check) => check.name === "binary")?.status).toBe("fail");
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  test("doctor without --harness keeps all-provider exit informational", async () => {
    const binDir = join(dir, "informational-bin");
    mkdirSync(binDir, { recursive: true });
    const installed = join(binDir, "opencode");
    writeFileSync(installed, "#!/bin/sh\necho 'opencode 2.0.28'\n");
    chmodSync(installed, 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const { io, out } = capture();
      expect(await main(["doctor", "--json"], io)).toBe(0);
      const report = JSON.parse(out.join("")) as Array<{ id: string; compatibility?: { status: string } }>;
      expect(report[0]).toMatchObject({ id: "opencode", compatibility: { status: "incompatible" } });
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });
});

describe("README command reference", () => {
  // The README calls itself the command reference. `hook` is the internal
  // stdin/stdout entry the installed wrappers call, so it is deliberately absent.
  test("lists every user-facing command the usage names", async () => {
    const { io, out } = capture();
    expect(await main(["help"], io)).toBe(0);
    const commands = /usage: harness <([^>]+)>/.exec(out.join(""))?.[1]?.split("|") ?? [];
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8");
    for (const command of commands.filter((name) => name !== "hook")) {
      expect(readme).toContain(`harness.mjs ${command}`);
    }
  });
});

describe("bin entry (the real process)", () => {
  // The README's command reference is written against bin/harness.mjs, but every
  // other test calls main() in-process with a capture io. These spawn the wrapper
  // so the default stdio wiring and the import.meta.main dispatch are covered too.
  const bin = join(import.meta.dir, "..", "bin", "harness.mjs");
  const version = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }).version;
  const runBin = (args: string[], input = ""): { status: number | null; stdout: string; stderr: string } => {
    const spawned = spawnSync(process.execPath, [bin, ...args], { input, encoding: "utf8", timeout: 30_000 });
    return { status: spawned.status, stdout: spawned.stdout, stderr: spawned.stderr };
  };

  test("--version prints through default stdio and exits 0", () => {
    const { status, stdout } = runBin(["--version"]);
    expect(status).toBe(0);
    expect(stdout).toBe(`harness ${version}\n`);
  });

  test("help prints the usage and exits 0", () => {
    const { status, stdout } = runBin(["help"]);
    expect(status).toBe(0);
    expect(stdout).toStartWith("usage: harness <");
  });

  test("an unknown command reports on stdout and exits 2", () => {
    const { status, stdout } = runBin(["bogus"]);
    expect(status).toBe(2);
    expect(stdout).toContain('unknown command "bogus"');
  });

  test("hook reads the piped stdin and writes the provider decision", () => {
    // No armed state in the temp cwd: the handler allows the stop in claude-code's dialect.
    const { status, stdout } = runBin(["hook", "--harness", "claude-code"], JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "done", session_id: "s1" }));
    expect(status).toBe(0);
    expect(stdout).toBe("{}");
  });

  test("hook rejects piped stdin over 64 KiB", () => {
    const input = JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "x".repeat(64 * 1024), session_id: "s1" });
    const { status, stdout } = runBin(["hook", "--harness", "claude-code"], input);
    expect(status).toBe(2);
    expect(stdout).toContain("stdin exceeds 65536 bytes");
  });
});

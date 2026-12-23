import { describe, expect, test } from "bun:test";
import { PROVIDERS, providerById } from "../src/registry.ts";
import { evaluateCompatibility, parseVersion } from "../src/compatibility.ts";
import type { DetailedVersionProbeResult } from "../src/run.ts";
import { parseOpencodeFamilyOutput } from "../src/providers/opencode.ts";
import { parseClaudeOutput } from "../src/providers/claude-code.ts";
import { parseCodexOutput } from "../src/providers/codex.ts";
import { parsePiOutput } from "../src/providers/pi.ts";
import { parseClineOutput } from "../src/providers/cline.ts";
import { parseKiroOutput, kiroAgentConfig } from "../src/providers/kiro.ts";

const CWD = "/tmp/harness-test";
const req = (over: Partial<{ prompt: string; model: string; noTools: boolean }> = {}) => ({
  prompt: "do the thing",
  cwd: CWD,
  ...over,
});

describe("registry shape", () => {
  test("eight providers with unique ids, opencode first", () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(["opencode", "claude-code", "codex", "pi", "kilo", "cline", "kiro", "oh-my-pi"]);
    expect(new Set(PROVIDERS.map((p) => p.id)).size).toBe(8);
  });

  test("journalHooks is stated false everywhere except cline, which cannot continue", () => {
    for (const provider of PROVIDERS) {
      expect(provider.capabilities.journalHooks).toBe(provider.id === "cline");
    }
    expect(providerById("cline").capabilities.stopHook).toBe(false);
  });

  test("unknown id throws listing valid ids", () => {
    expect(() => providerById("aider")).toThrow(/unknown harness "aider"; valid ids: opencode/);
  });

  test("oh-my-pi is Pi-family: omp binary, pi command shape, pi parser, instructions-only install", () => {
    const omp = providerById("oh-my-pi");
    expect(omp.binaries).toEqual(["omp", "oh-my-pi"]);
    expect(omp.generateCommand(req())).toEqual({ file: "omp", args: ["-p", "--no-session", "--mode", "json", "do the thing"] });
    expect(omp.generateCommand(req({ noTools: true }))).toEqual({
      file: "omp",
      args: ["-p", "--no-session", "--mode", "json", "--no-tools", "do the thing"],
    });
    expect(omp.generateCommand(req({ noTools: true, model: "fake/fake-model" }))).toEqual({
      file: "omp",
      args: ["-p", "--no-session", "--mode", "json", "--model", "fake/fake-model", "--no-tools", "do the thing"],
    });
    // The parser is Pi's own: the same message_end JSONL shape its sessions use.
    expect(omp.parseGenerateOutput(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }))).toBe("ok");
    const plan = omp.installPlan("project", { projectDir: CWD, homeDir: CWD, configDir: CWD, packageDir: CWD });
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ kind: "append-block", path: `${CWD}/AGENTS.md` });
  });
});

describe("generate commands", () => {
  test("opencode run --format json", () => {
    expect(providerById("opencode").generateCommand(req())).toEqual({ file: "opencode", args: ["run", "--format", "json", "do the thing"] });
  });

  test("claude -p json, no-tools empties the tool list", () => {
    const claude = providerById("claude-code");
    expect(claude.generateCommand(req()).args).toEqual(["-p", "--output-format", "json", "do the thing"]);
    expect(claude.generateCommand(req({ noTools: true })).args).toContain("--tools");
    expect(claude.capabilities.evaluatorNoTools).toBe(true);
  });

  test("codex exec --json, evaluator is read-only sandbox", () => {
    const codex = providerById("codex");
    expect(codex.generateCommand(req()).args.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(codex.generateCommand(req({ noTools: true })).args).toContain("--sandbox");
  });

  test("pi -p --mode json with --no-tools for the evaluator", () => {
    const pi = providerById("pi");
    expect(pi.generateCommand(req({ noTools: true })).args).toContain("--no-tools");
    expect(pi.capabilities.nativeExtension).toBe(true);
  });

  test("kilo run --format json --auto for worker, not for evaluator", () => {
    const kilo = providerById("kilo");
    expect(kilo.generateCommand(req())).toEqual({
      file: "kilo",
      args: ["run", "--format", "json", "--auto", "do the thing"],
    });
    expect(kilo.generateCommand(req({ noTools: true }))).toEqual({
      file: "kilo",
      args: ["run", "--format", "json", "do the thing"],
    });
  });

  test("cline --json positional prompt", () => {
    expect(providerById("cline").generateCommand(req()).args).toEqual(["--json", "do the thing"]);
  });

  test("kiro chat headless stream-json, trust-all only for worker", () => {
    const kiro = providerById("kiro");
    expect(kiro.generateCommand(req()).args).toContain("--trust-all-tools");
    expect(kiro.generateCommand(req({ noTools: true })).args).not.toContain("--trust-all-tools");
    expect(kiro.generateCommand(req()).args).toContain("stream-json");
  });

  test("model flag threads through where supported", () => {
    expect(providerById("pi").generateCommand(req({ model: "openai/gpt-x" })).args).toContain("openai/gpt-x");
    expect(providerById("codex").generateCommand(req({ model: "gpt-x" })).args).toContain("gpt-x");
    expect(providerById("kilo").generateCommand(req({ model: "anthropic/claude-x" })).args).toContain("anthropic/claude-x");
  });
});

describe("parsers", () => {
  test("opencode family: last text message wins, parts join", () => {
    const stdout = [
      JSON.stringify({ type: "text", part: { type: "text", text: "working ", messageID: "m1" } }),
      JSON.stringify({ type: "text", part: { type: "text", text: "step done", messageID: "m1" } }),
      JSON.stringify({ type: "text", part: { type: "text", text: "final answer", messageID: "m2" } }),
    ].join("\n");
    expect(parseOpencodeFamilyOutput(stdout, "opencode")).toBe("final answer");
  });

  test("opencode family: transport error record throws its message (live-captured shape)", () => {
    const stdout = JSON.stringify({ type: "error", timestamp: 1, sessionID: "s", error: { type: "provider.transport", message: "ECONNREFUSED: Unable to connect." } });
    expect(() => parseOpencodeFamilyOutput(stdout, "opencode")).toThrow(/ECONNREFUSED/);
  });

  test("opencode family: Kilo SDK error throws its nested data message", () => {
    const stdout = JSON.stringify({ type: "error", error: { name: "ProviderAuthError", data: { message: "Invalid provider credentials" } } });
    expect(() => parseOpencodeFamilyOutput(stdout, "kilo")).toThrow(/Invalid provider credentials/);
  });

  test("opencode family: Kilo string error throws its text", () => {
    const stdout = JSON.stringify({ type: "error", error: "Kilo provider unavailable" });
    expect(() => parseOpencodeFamilyOutput(stdout, "kilo")).toThrow(/Kilo provider unavailable/);
  });

  test("claude: success result object", () => {
    expect(parseClaudeOutput(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "hello" }))).toBe("hello");
  });

  test("claude: error result throws", () => {
    expect(() => parseClaudeOutput(JSON.stringify({ type: "result", subtype: "error", is_error: true, result: "bad auth" }))).toThrow(/bad auth/);
  });

  test("codex: last completed agent_message wins (vendor-docs sample shape)", () => {
    const stdout = [
      '{"type":"thread.started","thread_id":"t1"}',
      '{"type":"turn.started"}',
      '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"first draft"}}',
      '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Repo contains docs, sdk, and examples directories."}}',
      '{"type":"turn.completed","usage":{"input_tokens":10}}',
    ].join("\n");
    expect(parseCodexOutput(stdout)).toBe("Repo contains docs, sdk, and examples directories.");
  });

  test("claude: non-JSON and non-object output throw instead of reading as empty", () => {
    expect(() => parseClaudeOutput("not json")).toThrow(/was not a JSON result object/);
    expect(() => parseClaudeOutput("[]")).toThrow(/was not a JSON object/);
  });

  test("codex: turn.failed and error events throw the vendor message", () => {
    expect(() => parseCodexOutput('{"type":"turn.failed","error":{"message":"model overloaded"}}')).toThrow(/model overloaded/);
    expect(() => parseCodexOutput('{"type":"error","message":"stream broke"}')).toThrow(/stream broke/);
  });

  test("pi: last message_end assistant text blocks (live-captured shape)", () => {
    const stdout = [
      JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "ok" }] } }),
    ].join("\n");
    expect(parsePiOutput(stdout)).toBe("ok");
  });

  test("pi: aborted run with no text throws", () => {
    expect(() => parsePiOutput('{"type":"agent_settled","aborted":true}')).toThrow(/aborted/);
  });

  test("cline: reauthentication error record throws (live-captured shape)", () => {
    const stdout = '{"ts":"2026-12-10T19:22:39.936Z","type":"error","message":"cline requires re-authentication."}';
    expect(() => parseClineOutput(stdout)).toThrow(/re-authentication/);
  });

  test("cline: result record text", () => {
    expect(parseClineOutput('{"type":"result","text":"done"}')).toBe("done");
  });
  test("cline: documented run_result record is the final answer (CLI reference shape)", () => {
    const stdout = [
      '{"type":"agent_event","text":"working"}',
      '{"type":"run_result","finishReason":"completed","iterations":2,"usage":{"inputTokens":1},"durationMs":12,"model":"x","text":"final answer"}',
    ].join("\n");
    expect(parseClineOutput(stdout)).toBe("final answer");
  });
  test("cline: run_result without text names its finishReason", () => {
    expect(() => parseClineOutput('{"type":"run_result","finishReason":"max_iterations"}')).toThrow(/without final text \(max_iterations\)/);
  });
  test("cline: run_aborted record throws its message or a plain abort error", () => {
    expect(() => parseClineOutput('{"type":"run_aborted","message":"user cancelled"}')).toThrow(/user cancelled/);
    expect(() => parseClineOutput('{"type":"run_aborted"}')).toThrow(/cline run aborted/);
  });

  test("cline: purely non-JSON stdout falls back to trimmed styled text", () => {
    expect(parseClineOutput("  plain styled answer \n")).toBe("plain styled answer");
  });

  test("cline: empty stdout throws instead of returning an empty answer", () => {
    expect(() => parseClineOutput("")).toThrow(/no final text record/);
  });
  test("cline: malformed JSON record line throws instead of returning earlier text", () => {
    expect(() => parseClineOutput('{"type":"result","text":"ok"}\n{"type":"error",')).toThrow(/not JSON/);
    expect(() => parseClineOutput("[]")).toThrow(/not a JSON object/);
  });

  test("kiro: runFinished finalText wins (live-captured shape)", () => {
    const stdout = [
      JSON.stringify({ type: "sessionUpdate", data: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk" } } }),
      JSON.stringify({ type: "runFinished", data: { sessionId: "s", status: "success", stopReason: "end_turn", finalText: "ok", finalTextTruncated: false } }),
    ].join("\n");
    expect(parseKiroOutput(stdout)).toBe("ok");
  });

  test("kiro: runError record throws its message", () => {
    const stdout = JSON.stringify({ type: "runError", data: { sessionId: null, stage: "prompt", message: "model unavailable" } });
    expect(() => parseKiroOutput(stdout)).toThrow(/model unavailable/);
  });

  test("malformed JSONL line throws instead of reading as empty", () => {
    expect(() => parsePiOutput("not json")).toThrow(/not JSON/);
  });
});

describe("hook dialects", () => {
  test("claude and codex continue with decision block + reason, allow with {}", () => {
    for (const id of ["claude-code", "codex"] as const) {
      const provider = providerById(id);
      expect(provider.renderStopDecision({ action: "allow" })).toBe("{}");
      expect(JSON.parse(provider.renderStopDecision({ action: "continue", reason: "keep going" }))).toEqual({ decision: "block", reason: "keep going" });
    }
  });

  test("non-hook providers render no decision text", () => {
    expect(providerById("kilo").renderStopDecision({ action: "continue", reason: "x" })).toBe("");
    expect(providerById("opencode").renderStopDecision({ action: "allow" })).toBe("");
  });
});

describe("install plans", () => {
  const roots = { projectDir: "/proj", homeDir: "/home/u", configDir: "/home/u/.config", packageDir: "/pkg/harness" };

  test("claude project plan merges Stop hook, CLAUDE.md block, wrapper script", () => {
    const plan = providerById("claude-code").installPlan("project", roots);
    expect(plan.map((f) => f.kind)).toEqual(["json-merge", "append-block", "write"]);
    expect(plan[0]?.path).toBe("/proj/.claude/settings.json");
  });

  test("codex project plan merges .codex/hooks.json and AGENTS.md", () => {
    const plan = providerById("codex").installPlan("project", roots);
    expect(plan[0]?.path).toBe("/proj/.codex/hooks.json");
    expect(plan[1]?.path).toBe("/proj/AGENTS.md");
  });

  test("codex global plan defaults to ~/.codex when CODEX_HOME is unset", () => {
    const plan = providerById("codex").installPlan("global", roots);
    expect(plan[0]?.path).toBe("/home/u/.codex/hooks.json");
    expect(plan[1]?.path).toBe("/home/u/.codex/AGENTS.md");
  });

  test("codex global plan honors CODEX_HOME for hooks and instructions, project plan unaffected", () => {
    const codexRoots = { ...roots, codexHome: "/codex-home" };
    const globalPlan = providerById("codex").installPlan("global", codexRoots);
    expect(globalPlan[0]?.path).toBe("/codex-home/hooks.json");
    expect(globalPlan[1]?.path).toBe("/codex-home/AGENTS.md");
    const projectPlan = providerById("codex").installPlan("project", codexRoots);
    expect(projectPlan[0]?.path).toBe("/proj/.codex/hooks.json");
    expect(projectPlan[1]?.path).toBe("/proj/AGENTS.md");
  });

  test("pi plan copies the extension file and merges AGENTS.md", () => {
    const plan = providerById("pi").installPlan("project", roots);
    expect(plan[0]).toMatchObject({ kind: "copy", from: "pi-extension/goal-loop.ts" });
    expect(plan[0]?.path).toBe("/proj/.pi/extensions/goal-loop.ts");
  });

  test("kiro agent config carries the instruction prompt and validates by shape", () => {
    const config = kiroAgentConfig();
    expect(config.name).toBe("goal-loop");
    expect(String(config.prompt)).toContain("goal-loop goals");
    expect(config.hooks).toBeUndefined();
  });

  test("kilo plan appends AGENTS.md at the project root or the global config dir", () => {
    expect(providerById("kilo").installPlan("project", roots)[0]?.path).toBe("/proj/AGENTS.md");
    expect(providerById("kilo").installPlan("global", roots)[0]?.path).toBe("/home/u/.config/kilo/AGENTS.md");
  });

  test("opencode plan is empty (plugin installer owns it)", () => {
    expect(providerById("opencode").installPlan("project", roots)).toEqual([]);
  });
});

describe("compatibility checks", () => {
  const opencode = providerById("opencode");
  const compatibilityProbe = (firstLine: string, over: Partial<DetailedVersionProbeResult> = {}): DetailedVersionProbeResult => ({
    exitCode: 0,
    stdout: `${firstLine}\n`,
    stderr: "",
    firstLine,
    ...over,
  });

  test("parses provider prefixes, a leading v, build metadata, and prereleases", () => {
    expect(parseVersion("opencode 2.0.29")).toMatchObject({ major: 2, minor: 0, patch: 29, prerelease: [] });
    expect(parseVersion("v2.0.30")).toMatchObject({ major: 2, minor: 0, patch: 30 });
    expect(parseVersion("opencode 2.0.29-rc.1")).toMatchObject({ prerelease: ["rc", "1"] });
    expect(parseVersion("opencode 2.0.29+build.7")).toMatchObject({ major: 2, minor: 0, patch: 29, prerelease: [] });
    expect(parseVersion("opencode not-a-version")).toBeUndefined();
  });
  test("rejects four-part versions instead of matching a shifted three-part suffix", () => {
    expect(parseVersion("opencode 1.2.0.29")).toBeUndefined();
    expect(parseVersion("2.0.29.1")).toBeUndefined();
    expect(evaluateCompatibility(opencode, true, compatibilityProbe("opencode 1.2.0.29")).status).toBe("unknown");
  });

  test("accepts OpenCode at and above the minimum version", () => {
    for (const firstLine of ["opencode 2.0.29", "v2.0.29", "opencode 2.5.1", "opencode 2.0.29+build.7"]) {
      const report = evaluateCompatibility(opencode, true, compatibilityProbe(firstLine));
      expect(report.status).toBe("compatible");
      expect(report.checks.map((check) => check.name)).toEqual(["binary", "version-probe", "minimum-version"]);
      expect(report.checks.every((check) => check.status === "pass")).toBe(true);
    }
  });

  test("rejects OpenCode below the minimum version with upgrade remediation", () => {
    const report = evaluateCompatibility(opencode, true, compatibilityProbe("opencode 2.0.28"));
    expect(report.status).toBe("incompatible");
    expect(report.checks.find((check) => check.name === "minimum-version")).toMatchObject({
      status: "fail",
      remediation: "Upgrade opencode to >=2.0.29.",
    });
  });

  test("orders prereleases against a prerelease minimum by semver identifier rules", () => {
    const prereleaseMinimum = { ...opencode, compatibility: { minimumVersion: "2.0.29-rc.2" } };
    expect(evaluateCompatibility(prereleaseMinimum, true, compatibilityProbe("opencode 2.0.29-rc.1")).status).toBe("incompatible");
    expect(evaluateCompatibility(prereleaseMinimum, true, compatibilityProbe("opencode 2.0.29-rc.2")).status).toBe("compatible");
    expect(evaluateCompatibility(prereleaseMinimum, true, compatibilityProbe("opencode 2.0.29-rc.10")).status).toBe("compatible");
    expect(evaluateCompatibility(prereleaseMinimum, true, compatibilityProbe("opencode 2.0.29-rc")).status).toBe("incompatible");
    expect(evaluateCompatibility(prereleaseMinimum, true, compatibilityProbe("opencode 2.0.29-alpha.9")).status).toBe("incompatible");
    expect(evaluateCompatibility(prereleaseMinimum, true, compatibilityProbe("opencode 2.0.29-rc.1.1")).status).toBe("incompatible");
    expect(evaluateCompatibility(prereleaseMinimum, true, compatibilityProbe("opencode 2.0.29")).status).toBe("compatible");
    const numericMinimum = { ...opencode, compatibility: { minimumVersion: "2.0.29-1" } };
    expect(evaluateCompatibility(numericMinimum, true, compatibilityProbe("opencode 2.0.29-alpha")).status).toBe("compatible");
    expect(evaluateCompatibility(numericMinimum, true, compatibilityProbe("opencode 2.0.29-2")).status).toBe("compatible");
  });
  test("treats a prerelease of the minimum release as below it", () => {
    expect(evaluateCompatibility(opencode, true, compatibilityProbe("opencode 2.0.29-rc.1")).status).toBe("incompatible");
    expect(evaluateCompatibility(opencode, true, compatibilityProbe("opencode 2.0.30-rc.1")).status).toBe("compatible");
  });

  test("does not call a nonzero probe with version-like output compatible", () => {
    const report = evaluateCompatibility(opencode, true, compatibilityProbe("opencode 2.5.1", { exitCode: 1, stderr: "failed" }));
    expect(report.status).toBe("unknown");
    expect(report.checks.find((check) => check.name === "version-probe")?.status).toBe("unknown");
    expect(report.checks.find((check) => check.name === "minimum-version")?.status).toBe("unknown");
  });

  test("marks malformed and empty successful probes unknown", () => {
    for (const firstLine of ["opencode not-a-version", ""]) {
      expect(evaluateCompatibility(opencode, true, compatibilityProbe(firstLine)).status).toBe("unknown");
    }
  });

  test("marks a missing binary incompatible, including a spawn ENOENT", () => {
    const missing = evaluateCompatibility(opencode, false);
    expect(missing.status).toBe("incompatible");
    expect(missing.checks.find((check) => check.name === "binary")?.status).toBe("fail");
    const spawnMissing = evaluateCompatibility(opencode, true, {
      exitCode: null,
      stdout: "",
      stderr: "",
      error: "harness binary not found on PATH: opencode",
    });
    expect(spawnMissing.status).toBe("incompatible");
  });

  test("uses binary and version-probe checks without a floor for other providers", () => {
    const other = providerById("oh-my-pi");
    const report = evaluateCompatibility(other, true, compatibilityProbe("oh-my-pi 9.9.9"));
    expect(report.status).toBe("compatible");
    expect(report.checks.map((check) => check.name)).toEqual(["binary", "version-probe"]);
    expect(evaluateCompatibility(other, true, compatibilityProbe("not a version")).status).toBe("unknown");
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyInstall, removeInstall, BLOCK_END, BLOCK_START } from "../src/install.ts";
import { providerById } from "../src/registry.ts";
import type { InstallFile, InstallRoots } from "../src/types.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-install-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function roots(): InstallRoots {
  return { projectDir: dir, homeDir: dir, configDir: join(dir, ".config"), packageDir: join(dir, "pkg") };
}

describe("install application", () => {
  test("claude project install: settings merged, CLAUDE.md block appended, wrapper written; reinstall is unchanged", () => {
    const plan = providerById("claude-code").installPlan("project", roots());
    const first = applyInstall(plan, { packageDir: roots().packageDir });
    expect(first.map((r) => r.action)).toEqual(["created", "created", "created"]);

    const settings = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8")) as Record<string, unknown>;
    const hooks = settings.hooks as Record<string, unknown[]>;
    expect(hooks.Stop).toHaveLength(1);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toContain(BLOCK_START);

    const second = applyInstall(plan, { packageDir: roots().packageDir });
    expect(second.map((r) => r.action)).toEqual(["unchanged", "unchanged", "unchanged"]);
  });

  test("json merge preserves unrelated user settings and settings survive uninstall without our handler", () => {
    const settingsPath = join(dir, ".claude", "settings.json");
    const { mkdirSync } = require("node:fs") as typeof import("node:fs");
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ model: "opus", hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "my-lint" }] }] }, "hooks.json.bak": 1 }, null, 2));
    const plan = providerById("claude-code").installPlan("project", roots());
    applyInstall(plan, { packageDir: roots().packageDir });
    let settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    expect(settings.model).toBe("opus");
    expect((settings.hooks as Record<string, unknown>).PreToolUse).toBeDefined();

    removeInstall(plan, { packageDir: roots().packageDir });
    settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    expect(settings.model).toBe("opus");
    const hooks = settings.hooks as Record<string, unknown>;
    expect(hooks.Stop).toBeUndefined();
    expect(hooks.PreToolUse).toBeDefined();
    expect(existsSync(join(dir, "CLAUDE.md"))).toBe(true);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).not.toContain(BLOCK_START);
    expect(existsSync(join(dir, ".goal-loop", "harness", "hook-claude-code.mjs"))).toBe(false);
  });

  test("reinstall after a timeout-only edit keeps one Stop group (handler-command identity)", () => {
    const settingsPath = join(dir, ".claude", "settings.json");
    const plan = providerById("claude-code").installPlan("project", roots());
    applyInstall(plan, { packageDir: roots().packageDir });
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: { Stop: { hooks: { timeout: number }[] }[] } };
    settings.hooks.Stop[0]!.hooks[0]!.timeout = 60;
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

    applyInstall(plan, { packageDir: roots().packageDir });
    const after = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: { Stop: { hooks: { timeout: number }[] }[] } };
    expect(after.hooks.Stop).toHaveLength(1);
    expect(after.hooks.Stop[0]!.hooks[0]!.timeout).toBe(180);
  });

  test("reinstall collapses duplicate Stop groups left by a timeout-only edit", () => {
    const settingsPath = join(dir, ".claude", "settings.json");
    const plan = providerById("claude-code").installPlan("project", roots());
    applyInstall(plan, { packageDir: roots().packageDir });
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: { Stop: unknown[] } };
    settings.hooks.Stop.push(settings.hooks.Stop[0]);
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

    applyInstall(plan, { packageDir: roots().packageDir });
    const after = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: { Stop: unknown[] } };
    expect(after.hooks.Stop).toHaveLength(1);
  });

  test("uninstall after a timeout-only edit removes the Stop group and keeps user hooks", () => {
    const settingsPath = join(dir, ".claude", "settings.json");
    const plan = providerById("claude-code").installPlan("project", roots());
    applyInstall(plan, { packageDir: roots().packageDir });
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: Record<string, unknown> };
    settings.hooks.PreToolUse = [{ hooks: [{ type: "command", command: "my-lint" }] }];
    const stop = settings.hooks.Stop as { hooks: { timeout: number }[] }[];
    stop[0]!.hooks[0]!.timeout = 60;
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

    removeInstall(plan, { packageDir: roots().packageDir });
    const after = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: Record<string, unknown> };
    expect(after.hooks.Stop).toBeUndefined();
    expect(after.hooks.PreToolUse).toBeDefined();
  });

  test("append-block preserves user content around the block", () => {
    const agents = join(dir, "AGENTS.md");
    writeFileSync(agents, "# Mine\n\nkeep this\n");
    const plan = providerById("codex").installPlan("project", roots()).filter((f) => f.kind === "append-block");
    applyInstall(plan, { packageDir: roots().packageDir });
    let text = readFileSync(agents, "utf8");
    expect(text).toContain("keep this");
    expect(text).toContain("goal-loop goals");
    removeInstall(plan, { packageDir: roots().packageDir });
    text = readFileSync(agents, "utf8");
    expect(text).toContain("keep this");
    expect(text).not.toContain(BLOCK_START);
  });

  test("uninstall leaves the user's own newline runs byte-identical", () => {
    const agents = join(dir, "AGENTS.md");
    const userText = "# Mine\n\n\n\nkeep this\n";
    writeFileSync(agents, userText);
    const plan = providerById("codex").installPlan("project", roots()).filter((f) => f.kind === "append-block");
    applyInstall(plan, { packageDir: roots().packageDir });
    removeInstall(plan, { packageDir: roots().packageDir });
    expect(readFileSync(agents, "utf8")).toBe(userText);
  });
  test("stray start marker does not pair across user content on install or uninstall", () => {
    const agents = join(dir, "AGENTS.md");
    writeFileSync(agents, `# Mine\n${BLOCK_START}\nuser notes between markers\n`);
    const plan = providerById("codex").installPlan("project", roots()).filter((f) => f.kind === "append-block");
    applyInstall(plan, { packageDir: roots().packageDir });
    expect(readFileSync(agents, "utf8")).toContain("user notes between markers");
    applyInstall(plan, { packageDir: roots().packageDir });
    expect(readFileSync(agents, "utf8")).toContain("user notes between markers");
    removeInstall(plan, { packageDir: roots().packageDir });
    const text = readFileSync(agents, "utf8");
    expect(text).toContain("user notes between markers");
    expect(text).not.toContain("goal-loop goals");
  });
  test("stray end marker does not stop uninstall from removing our block", () => {
    const agents = join(dir, "AGENTS.md");
    writeFileSync(agents, `# Mine\n${BLOCK_END}\nkeep this\n`);
    const plan = providerById("codex").installPlan("project", roots()).filter((f) => f.kind === "append-block");
    applyInstall(plan, { packageDir: roots().packageDir });
    removeInstall(plan, { packageDir: roots().packageDir });
    const text = readFileSync(agents, "utf8");
    expect(text).toContain("keep this");
    expect(text).not.toContain("goal-loop goals");
  });

  test("rewriting an existing file keeps its mode on install and uninstall", () => {
    const agents = join(dir, "AGENTS.md");
    writeFileSync(agents, "# Mine\n");
    chmodSync(agents, 0o600);
    const plan = providerById("codex").installPlan("project", roots()).filter((f) => f.kind === "append-block");
    applyInstall(plan, { packageDir: roots().packageDir });
    expect(statSync(agents).mode & 0o777).toBe(0o600);
    removeInstall(plan, { packageDir: roots().packageDir });
    expect(statSync(agents).mode & 0o777).toBe(0o600);
  });
  test("reinstall restores a missing execute bit on an executable file with unchanged content", () => {
    const hook = join(dir, "hook.sh");
    const plan: InstallFile[] = [{ kind: "write", path: hook, content: "#!/bin/sh\n", executable: true }];
    applyInstall(plan, { packageDir: roots().packageDir });
    expect(statSync(hook).mode & 0o111).not.toBe(0);
    chmodSync(hook, 0o600);
    const results = applyInstall(plan, { packageDir: roots().packageDir });
    expect(results[0]?.action).toBe("unchanged");
    expect(statSync(hook).mode & 0o111).not.toBe(0);
  });
  test("reinstall repairs a missing execute bit through a project-internal symlink leaf", () => {
    const project = join(dir, "project");
    const real = join(project, "shared", "hook.sh");
    const link = join(project, ".goal-loop", "hook.sh");
    mkdirSync(join(project, "shared"), { recursive: true });
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    writeFileSync(real, "#!/bin/sh\n");
    chmodSync(real, 0o600);
    symlinkSync(real, link);
    const plan: InstallFile[] = [{ kind: "write", path: link, content: "#!/bin/sh\n", executable: true }];
    const opts = { packageDir: join(project, "pkg"), projectRoot: project };
    const results = applyInstall(plan, opts);
    expect(results[0]?.action).toBe("unchanged");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(statSync(real).mode & 0o111).not.toBe(0);
  });
  test("install collapses duplicate well-formed blocks and uninstall removes every copy", () => {
    const agents = join(dir, "AGENTS.md");
    const plan = providerById("codex").installPlan("project", roots()).filter((f) => f.kind === "append-block");
    applyInstall(plan, { packageDir: roots().packageDir });
    const once = readFileSync(agents, "utf8");
    writeFileSync(agents, `${once}\nkeep this\n\n${once}`);
    applyInstall(plan, { packageDir: roots().packageDir });
    const collapsed = readFileSync(agents, "utf8");
    expect(collapsed.split(BLOCK_START)).toHaveLength(2);
    expect(collapsed).toContain("keep this");
    writeFileSync(agents, `${collapsed}\nkeep this\n\n${collapsed}`);
    removeInstall(plan, { packageDir: roots().packageDir });
    const text = readFileSync(agents, "utf8");
    expect(text).not.toContain(BLOCK_START);
    expect(text).not.toContain(BLOCK_END);
    expect(text).toContain("keep this");
  });
  test("modified files are backed up before update, backups never overwritten", () => {
    writeFileSync(join(dir, "CLAUDE.md"), "v1\n");
    const plan = providerById("claude-code").installPlan("project", roots());
    applyInstall(plan, { packageDir: roots().packageDir, now: () => 1_700_000_000_000 });
    const afterFirst = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    expect(afterFirst).toContain("v1");
    const bak = join(dir, "CLAUDE.md.bak-2023-11-14T22-13-20-000Z");
    expect(existsSync(bak)).toBe(true);
    expect(readFileSync(bak, "utf8")).toBe("v1\n");
  });

  test("uninstall keeps a user-modified written file and reports it", () => {
    const plan = providerById("kiro").installPlan("project", roots());
    applyInstall(plan, { packageDir: roots().packageDir });
    const agentPath = join(dir, ".kiro", "agents", "goal-loop.json");
    writeFileSync(agentPath, '{"name":"goal-loop","prompt":"my edits"}');
    const results = removeInstall(plan, { packageDir: roots().packageDir });
    expect(results[0]?.action).toBe("kept-modified");
    expect(readFileSync(agentPath, "utf8")).toContain("my edits");
  });

  test("dry run reports actions without writing", () => {
    const plan = providerById("claude-code").installPlan("project", roots());
    const results = applyInstall(plan, { packageDir: roots().packageDir, dryRun: true });
    expect(results.map((r) => r.action)).toEqual(["created", "created", "created"]);
    expect(existsSync(join(dir, ".claude", "settings.json"))).toBe(false);
  });

  test("pi copy install lands the extension source itself", () => {
    const pkg = join(dir, "pkg");
    const sourceDir = join(pkg, "pi-extension");
    const { mkdirSync } = require("node:fs") as typeof import("node:fs");
    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(join(sourceDir, "goal-loop.ts"), "// extension v1\n");
    const plan = providerById("pi").installPlan("project", roots());
    applyInstall(plan, { packageDir: pkg });
    expect(readFileSync(join(dir, ".pi", "extensions", "goal-loop.ts"), "utf8")).toBe("// extension v1\n");
    const removed = removeInstall(plan, { packageDir: pkg });
    expect(removed[0]?.action).toBe("removed");
    expect(existsSync(join(dir, ".pi", "extensions", "goal-loop.ts"))).toBe(false);
  });

  test("cline project install: rules and hook wrapper, no journal hooks outside global", () => {
    const plan = providerById("cline").installPlan("project", roots());
    const paths = plan.map((f) => f.path).sort();
    expect(paths).toEqual([join(dir, ".cline", "rules", "goal-loop.md"), join(dir, ".goal-loop", "harness", "hook-cline.mjs")].sort());
    applyInstall(plan, { packageDir: roots().packageDir });
    expect(existsSync(join(dir, ".cline", "hooks", "TaskStart"))).toBe(false);
  });

  test("cline global install adds the TaskStart/TaskComplete journal hooks", () => {
    const plan = providerById("cline").installPlan("global", roots());
    const hooks = plan.filter((f) => f.kind === "write" && f.path.startsWith(join(dir, ".cline", "hooks")));
    expect(hooks.map((f) => f.path).sort()).toEqual([join(dir, ".cline", "hooks", "TaskComplete"), join(dir, ".cline", "hooks", "TaskStart")]);
    for (const hook of hooks) expect(hook.kind === "write" && hook.executable).toBe(true);
  });

  test("merge into unparseable JSON refuses instead of overwriting", () => {
    const settingsPath = join(dir, ".claude", "settings.json");
    const { mkdirSync } = require("node:fs") as typeof import("node:fs");
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(settingsPath, "{not json");
    const plan = providerById("claude-code").installPlan("project", roots()).filter((f) => f.kind === "json-merge");
    expect(() => applyInstall(plan, { packageDir: roots().packageDir })).toThrow(/unparseable/);
    expect(readFileSync(settingsPath, "utf8")).toBe("{not json");
  });

  test("uninstall keeps an unparseable json-merge file byte-identical", () => {
    const settingsPath = join(dir, ".claude", "settings.json");
    const plan = providerById("claude-code").installPlan("project", roots()).filter((f) => f.kind === "json-merge");
    applyInstall(plan, { packageDir: roots().packageDir });
    writeFileSync(settingsPath, "{not json");

    const results = removeInstall(plan, { packageDir: roots().packageDir });
    expect(results[0]?.action).toBe("kept-modified");
    expect(readFileSync(settingsPath, "utf8")).toBe("{not json");
  });

  test("uninstall prunes our value out of an array the user grew", () => {
    const path = join(dir, "custom.json");
    writeFileSync(path, `${JSON.stringify({ list: ["ours", "theirs"], keep: 1 }, null, 2)}\n`);
    const plan: InstallFile[] = [{ kind: "json-merge", path, value: { list: "ours" } }];

    const results = removeInstall(plan, { packageDir: roots().packageDir });
    expect(results[0]?.action).toBe("updated");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ list: ["theirs"], keep: 1 });
  });

  test("uninstall leaves a scalar the user put where our object was", () => {
    const path = join(dir, "custom.json");
    const userText = `${JSON.stringify({ agent: "mine", keep: true }, null, 2)}\n`;
    writeFileSync(path, userText);
    const plan: InstallFile[] = [{ kind: "json-merge", path, value: { agent: { name: "goal-loop" } } }];

    const results = removeInstall(plan, { packageDir: roots().packageDir });
    expect(results[0]?.action).toBe("unchanged");
    expect(readFileSync(path, "utf8")).toBe(userText);
  });

  test("install replaces an incompatible scalar with our object instead of dropping the entry", () => {
    // A user field that is not the shape we manage must still end up carrying our entry, or the
    // harness hook silently never installs. The scalar is replaced, unrelated siblings survive.
    const path = join(dir, "custom.json");
    writeFileSync(path, `${JSON.stringify({ agent: "mine", keep: true }, null, 2)}\n`);
    const plan: InstallFile[] = [{ kind: "json-merge", path, value: { agent: { name: "goal-loop" } } }];

    const results = applyInstall(plan, { packageDir: roots().packageDir });
    expect(results[0]?.action).toBe("updated");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ agent: { name: "goal-loop" }, keep: true });
  });

  test("json no-op uninstall and reinstall keep compact user JSON byte-identical without new backups", () => {
    const project = join(dir, "project");
    const claudeDir = join(project, ".claude");
    const settings = join(claudeDir, "settings.json");
    mkdirSync(claudeDir, { recursive: true });
    const compact = '{"model":"opus"}\n';
    writeFileSync(settings, compact);
    const projectRoots = { ...roots(), projectDir: project };
    const plan = providerById("claude-code").installPlan("project", projectRoots).filter((f) => f.path === settings);
    const opts = { packageDir: projectRoots.packageDir, projectRoot: project };
    expect(removeInstall(plan, opts)[0]?.action).toBe("unchanged");
    expect(readFileSync(settings, "utf8")).toBe(compact);
    expect(readdirSync(claudeDir)).toEqual(["settings.json"]);
    expect(applyInstall(plan, opts)[0]?.action).toBe("updated");
    const compactInstalled = `${JSON.stringify(JSON.parse(readFileSync(settings, "utf8")))}\n`;
    writeFileSync(settings, compactInstalled);
    const backups = readdirSync(claudeDir).filter((f) => f.includes(".bak-")).length;
    expect(applyInstall(plan, opts)[0]?.action).toBe("unchanged");
    expect(readFileSync(settings, "utf8")).toBe(compactInstalled);
    expect(readdirSync(claudeDir).filter((f) => f.includes(".bak-"))).toHaveLength(backups);
  });
  test("project install and uninstall reject a symlinked parent without outside writes", () => {
    const project = join(dir, "project");
    const outside = join(dir, "outside");
    mkdirSync(project, { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(project, ".claude"));
    const projectRoots = { ...roots(), projectDir: project, homeDir: outside, configDir: join(outside, ".config") };
    const plan = providerById("claude-code").installPlan("project", projectRoots);
    const opts = { packageDir: projectRoots.packageDir, projectRoot: project };

    expect(() => applyInstall(plan, opts)).toThrow(/outside the project root/);
    expect(() => removeInstall(plan, opts)).toThrow(/outside the project root/);
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(project, "CLAUDE.md"))).toBe(false);
  });

  test("project install rejects a dangling leaf without following it", () => {
    const project = join(dir, "project");
    const outside = join(dir, "outside");
    const link = join(project, ".claude", "settings.json");
    const target = join(outside, "settings.json");
    mkdirSync(join(project, ".claude"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(target, link);
    const projectRoots = { ...roots(), projectDir: project, homeDir: outside, configDir: join(outside, ".config") };
    const plan = providerById("claude-code").installPlan("project", projectRoots);
    const opts = { packageDir: projectRoots.packageDir, projectRoot: project };

    expect(() => applyInstall(plan, opts)).toThrow(/canonically/);
    expect(() => removeInstall(plan, opts)).toThrow(/canonically/);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
  });
  test("project install and uninstall edit through a project-internal symlink leaf", () => {
    const project = join(dir, "project");
    const real = join(project, "shared", "settings.json");
    const link = join(project, ".claude", "settings.json");
    mkdirSync(join(project, "shared"), { recursive: true });
    mkdirSync(join(project, ".claude"), { recursive: true });
    writeFileSync(real, JSON.stringify({ model: "opus" }, null, 2));
    symlinkSync(real, link);
    const projectRoots = { ...roots(), projectDir: project };
    const plan = providerById("claude-code").installPlan("project", projectRoots).filter((f) => f.path === link);
    const opts = { packageDir: projectRoots.packageDir, projectRoot: project };
    expect(applyInstall(plan, opts)[0]?.action).toBe("updated");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const installed = JSON.parse(readFileSync(real, "utf8")) as { model: string; hooks: { Stop: unknown[] } };
    expect(installed.model).toBe("opus");
    expect(installed.hooks.Stop).toHaveLength(1);
    const shared = join(project, "shared");
    expect(readdirSync(shared).some((f) => f.includes(".bak-") && lstatSync(join(shared, f)).isFile())).toBe(true);
    expect(removeInstall(plan, opts)[0]?.action).toBe("updated");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const removed = JSON.parse(readFileSync(real, "utf8")) as { model: string; hooks?: { Stop?: unknown } };
    expect(removed.model).toBe("opus");
    expect(removed.hooks?.Stop).toBeUndefined();
  });
  test("project uninstall of a write file removes the real target through a symlink leaf and keeps the link", () => {
    const project = join(dir, "project");
    const real = join(project, "shared", "agent.md");
    const link = join(project, ".claude", "agent.md");
    mkdirSync(join(project, "shared"), { recursive: true });
    mkdirSync(join(project, ".claude"), { recursive: true });
    writeFileSync(real, "installed\n");
    symlinkSync(real, link);
    const projectRoots = { ...roots(), projectDir: project };
    const plan: InstallFile[] = [{ kind: "write", path: link, content: "installed\n" }];
    const opts = { packageDir: projectRoots.packageDir, projectRoot: project };
    expect(removeInstall(plan, { ...opts, dryRun: true })[0]?.action).toBe("removed");
    expect(existsSync(real)).toBe(true);
    expect(removeInstall(plan, opts)[0]?.action).toBe("removed");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(real)).toBe(false);
  });
});

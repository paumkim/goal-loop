/**
 * Presence-unknown probes for script/gate + script/diag: `existsSync` follows
 * symlinks, so a looped path (ELOOP) reads as absent — docs-auto moved SPEC blocks
 * out before failing on the archive, docs-watch silently skipped looped watch
 * paths, backlog-harvest rename-replaced a looped ledger, clear-caches reported a
 * looped cache "already absent"/verified-clean, and the read-only tools reported
 * empty/missing instead of failing loudly. Only ENOENT/ENOTDIR prove absence.
 * The same probes once stat-checked a path then scandir'd it unguarded, so a
 * regular file used as a directory leaked a raw ENOTDIR stack. The mirror case
 * — a directory where a file belongs — leaked a raw EISDIR stack in
 * spec-anchors, docs-auto, version-pins and bloat-budget's caps read.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLedger, saveLedger } from "../../script/diag/backlog-harvest.ts";
import { collectTrackedTextFiles } from "../../src/core/telemetry/todo-candidates.ts";
import { loadArtifacts } from "../../script/diag/diagnostics-summary.ts";
import { readModelCatalog } from "../../script/diag/model-switch.ts";
import { clearCaches, listWorktreeDirs, presentOrUnknown, type CacheFs } from "../../script/diag/clear-caches.ts";
import { hygieneScriptOf, runSelfcleanup, touchedPaths } from "../../script/gate/selfcleanup.ts";
import { parseApiSessions, parseCliSessions, sortTabsNewestFirst, statusOf } from "../../script/diag/tabs.ts";
import { ensureMaintenanceScaffold } from "../../src/core/foundation/bootstrap.ts";

const GATE_DIR = join(import.meta.dir, "../..", "script");

function scratch(prefix = "gate-diag-presence-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A symlink pointing at itself: stat/read fail with ELOOP while a file sits at the path. */
function looped(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  symlinkSync(path.split("/").pop() ?? "loop", path);
  return path;
}

const git = (dir: string, args: string[]): string =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function gitRepo(dir: string): void {
  git(dir, ["init", "-q", "-b", "dev"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "test"]);
}

describe("backlog-harvest looped ledger", () => {
  test("loadLedger fails loudly instead of treating a looped ledger as empty", () => {
    const dir = scratch();
    try {
      const path = looped(join(dir, "docs", "improvement-backlog.json"));
      expect(() => loadLedger(path)).toThrow(/ELOOP/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("saveLedger creates a missing docs/ directory instead of crashing on the temp write", () => {
    const dir = scratch();
    try {
      // loadLedger already promises a missing ledger loads empty; the save must keep that
      // promise when docs/ itself does not exist yet (the temp write used to die with ENOENT).
      const path = join(dir, "docs", "improvement-backlog.json");
      expect(loadLedger(path).items).toEqual([]);
      saveLedger(path, { version: 1, updatedAt: new Date().toISOString(), description: "x", items: [] });
      expect(existsSync(path)).toBe(true);
      expect(loadLedger(path).items).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("saveLedger refuses a looped ledger instead of rename-replacing the link", () => {
    const dir = scratch();
    try {
      const path = looped(join(dir, "docs", "improvement-backlog.json"));
      const ledger = { version: 1, updatedAt: new Date().toISOString(), description: "x", items: [] };
      expect(() => saveLedger(path, ledger)).toThrow(/ELOOP/);
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      expect(existsSync(`${path}.tmp`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("read-only diag probes fail loudly on looped paths", () => {
  test("loadArtifacts throws on a looped diagnostics dir; absent still returns []", () => {
    const dir = scratch();
    try {
      expect(loadArtifacts(join(dir, "absent"))).toEqual([]);
      expect(() => loadArtifacts(looped(join(dir, "diagnostics")))).toThrow(/ELOOP/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("loadArtifacts returns [] for a regular file used as the diagnostics dir", () => {
    const dir = scratch();
    try {
      const file = join(dir, "diagnostics");
      writeFileSync(file, "{}");
      expect(loadArtifacts(file)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("readModelCatalog throws on a looped model.json; absent still returns empty", () => {
    const dir = scratch();
    try {
      expect(readModelCatalog(dir)).toEqual({ recent: [], variants: {} });
      looped(join(dir, ".local", "state", "opencode", "model.json"));
      expect(() => readModelCatalog(dir)).toThrow(/ELOOP/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("tabs servicePassword throws on a looped service.json; absent still returns undefined", async () => {
    const dir = scratch();
    const prevHome = process.env.HOME;
    const prevPassword = process.env.OPENCODE_PASSWORD;
    try {
      delete process.env.OPENCODE_PASSWORD;
      process.env.HOME = dir;
      const mod = (await import("../../script/diag/tabs.ts")) as { servicePassword?: () => string | undefined };
      expect(typeof mod.servicePassword).toBe("function");
      expect(mod.servicePassword!()).toBeUndefined();
      looped(join(dir, ".config", "opencode", "service.json"));
      expect(() => mod.servicePassword!()).toThrow(/ELOOP/);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevPassword === undefined) delete process.env.OPENCODE_PASSWORD;
      else process.env.OPENCODE_PASSWORD = prevPassword;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("clear-caches looped cache", () => {
  test("a looped global cache is planned and removed, not reported already absent", () => {
    const dir = scratch("clear-caches-presence-");
    try {
      const cachePath = looped(join(dir, "global", "go-build"));
      const removed: string[] = [];
      const fs: CacheFs = {
        presentOrUnknown,
        worktreeDirs: (parent) =>
          presentOrUnknown(parent)
            ? readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
            : [],
        rmSync: (path) => {
          removed.push(path);
          rmSync(path, { recursive: true, force: true });
        },
      };
      const outcome = clearCaches(
        { repoRoot: dir, worktreeDir: "worktree", globalPaths: [{ label: "Go build cache", path: cachePath }] },
        fs,
        true,
      );
      expect(outcome.absent).toEqual([]);
      expect(outcome.plan.map((p) => p.path)).toEqual([cachePath]);
      expect(removed).toEqual([cachePath]);
      expect(() => lstatSync(cachePath)).toThrow(/ENOENT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listWorktreeDirs returns [] for absent and regular-file parents; looped still throws", () => {
    const dir = scratch("clear-caches-worktree-dirs-");
    try {
      const parent = join(dir, "worktree");
      expect(listWorktreeDirs(parent)).toEqual([]);
      const fileParent = join(dir, "worktree-file");
      writeFileSync(fileParent, "not a directory");
      expect(listWorktreeDirs(fileParent)).toEqual([]);
      mkdirSync(join(parent, "wt-a"), { recursive: true });
      writeFileSync(join(parent, "notes.txt"), "x");
      expect(listWorktreeDirs(parent)).toEqual(["wt-a"]);
      expect(() => listWorktreeDirs(looped(join(dir, "looped-worktree")))).toThrow(/ELOOP/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("selfcleanup hygiene looped script", () => {
  test("a looped hygiene script fails instead of silently skipping (exit 0); absent still skips", () => {
    const dir = scratch("selfcleanup-presence-");
    try {
      gitRepo(dir);
      writeFileSync(join(dir, "a.txt"), "x\n");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "initial"]);
      writeFileSync(join(dir, "a.txt"), "y\n");
      const absent = runSelfcleanup({ root: dir, mainRoot: dir, apply: false, only: ["hygiene"], env: join(dir, "missing.sh") });
      expect(absent.failed).toBe(false);
      expect(absent.lines.join("\n")).toContain("hygiene: skipped — no hygiene script");
      const report = runSelfcleanup({
        root: dir,
        mainRoot: dir,
        apply: false,
        only: ["hygiene"],
        env: looped(join(dir, "hygiene.sh")),
      });
      expect(report.failed).toBe(true);
      expect(report.lines.join("\n")).toContain("hygiene: FAILED");
      expect(report.lines.join("\n")).toContain("ELOOP");
      expect(report.lines.join("\n")).not.toContain("skipped");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("selfcleanup presence-unknown probes", () => {
  test("a looped touched path fails compile instead of silently skipping it; a deleted path still skips", () => {
    const dir = scratch("selfcleanup-touched-presence-");
    try {
      gitRepo(dir);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "tui.tsx"), "x\n");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "initial"]);
      // Deleted tracked path: ENOENT proves absence, so it stays excluded and compile skips.
      rmSync(join(dir, "src", "tui.tsx"));
      expect(touchedPaths(dir)).toEqual([]);
      const deleted = runSelfcleanup({ root: dir, mainRoot: dir, apply: false, only: ["compile"] });
      expect(deleted.failed).toBe(false);
      expect(deleted.lines.join("\n")).toContain("compile: skipped — TUI sources unchanged");
      // Looped symlink at the touched path: presence unknown, so the step must FAIL.
      looped(join(dir, "src", "tui.tsx"));
      expect(() => touchedPaths(dir)).toThrow(/ELOOP/);
      const report = runSelfcleanup({ root: dir, mainRoot: dir, apply: false, only: ["compile"] });
      expect(report.failed).toBe(true);
      expect(report.lines.join("\n")).toContain("compile: FAILED");
      expect(report.lines.join("\n")).toContain("ELOOP");
      expect(report.lines.join("\n")).not.toContain("skipped");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a looped coordinator config fails hygiene resolution instead of silently falling back; absent/unparseable still defaults", () => {
    const dir = scratch("selfcleanup-config-presence-");
    try {
      const fallback = join(dir, ".agents", "skills", "clean-code-habits", "scripts", "code-hygiene.sh");
      expect(hygieneScriptOf(dir, dir, undefined)).toBe(fallback);
      const config = join(dir, ".goal-loop", "coordinator", "config.json");
      mkdirSync(join(config, ".."), { recursive: true });
      writeFileSync(config, "{not json");
      expect(hygieneScriptOf(dir, dir, undefined)).toBe(fallback);
      rmSync(config);
      looped(config);
      expect(() => hygieneScriptOf(dir, dir, undefined)).toThrow(/ELOOP/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("gate CLI looped paths fail before side effects", () => {
  test("docs-auto reports a directory at SPEC.md instead of a raw EISDIR stack, before any write", () => {
    const dir = scratch("docs-auto-spec-dir-");
    try {
      gitRepo(dir);
      mkdirSync(join(dir, "docs"), { recursive: true });
      const changelog = "<html><body><!-- changes:start --><!-- changes:end --></body></html>\n";
      writeFileSync(join(dir, "docs", "changelog.html"), changelog);
      mkdirSync(join(dir, "SPEC.md"));
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "initial"]);
      const run = spawnSync("bun", [join(GATE_DIR, "gate", "docs-auto.ts"), "cli-slug"], {
        cwd: dir,
        env: GIT_ENV,
        encoding: "utf8",
      });
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain("docs-auto: SPEC.md is not a file");
      expect(`${run.stdout}${run.stderr}`).not.toContain("EISDIR");
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(changelog);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("docs-auto leaves SPEC byte-identical when the archive is looped", () => {
    const dir = scratch("docs-auto-presence-");
    try {
      gitRepo(dir);
      mkdirSync(join(dir, "docs"), { recursive: true });
      mkdirSync(join(dir, "specs", "archive"), { recursive: true });
      writeFileSync(join(dir, "docs", "changelog.html"), "<html><body><!-- changes:start --><!-- changes:end --></body></html>\n");
      looped(join(dir, "specs", "archive", "workstreams.md"));
      const region = "<!-- per-slug-workstreams:start -->\n<!-- per-slug-workstreams:end -->\n";
      const spec = `# SPEC\n${"filler\n".repeat(2075)}${region}`;
      writeFileSync(join(dir, "SPEC.md"), spec);
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "initial"]);
      const run = spawnSync("bun", [join(GATE_DIR, "gate", "docs-auto.ts"), "cli-slug"], {
        cwd: dir,
        env: GIT_ENV,
        encoding: "utf8",
      });
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(spec);
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).not.toContain("behavior-change: cli-slug");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("docs-watch once fails on a looped watched path before writing log or state", () => {
    const dir = scratch("docs-watch-presence-");
    try {
      gitRepo(dir);
      mkdirSync(join(dir, "docs"), { recursive: true });
      writeFileSync(join(dir, "docs", "changelog.html"), "<html><body><!-- changes:start --><!-- changes:end --></body></html>\n");
      writeFileSync(join(dir, "README.md"), "# x\n");
      looped(join(dir, "src"));
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "initial"]);
      const run = spawnSync("bun", [join(GATE_DIR, "gate", "docs-watch.ts"), "once"], {
        cwd: dir,
        env: GIT_ENV,
        encoding: "utf8",
      });
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
      expect(existsSync(join(dir, ".docs-watch.log"))).toBe(false);
      expect(existsSync(join(dir, ".docs-watch-state.json"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-anchors fails on a looped archive instead of silently archiving nothing", () => {
    const dir = scratch("spec-anchors-presence-");
    try {
      // spec-anchors resolves paths from its own location; copy it into a temp tree.
      const copied = join(dir, "script", "diag", "spec-anchors.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "diag", "spec-anchors.ts"), "utf8"));
      mkdirSync(join(dir, "specs", "archive"), { recursive: true });
      looped(join(dir, "specs", "archive", "workstreams.md"));
      const spec = "# SPEC\nshort\n";
      writeFileSync(join(dir, "SPEC.md"), spec);
      const run = spawnSync("bun", [copied, "archive"], { cwd: dir, encoding: "utf8" });
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(spec);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-anchors archives into a specs/archive/ that does not exist yet", () => {
    const dir = scratch("spec-anchors-no-archive-dir-");
    try {
      // spec-anchors resolves paths from its own location; copy it into a temp tree.
      const copied = join(dir, "script", "diag", "spec-anchors.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "diag", "spec-anchors.ts"), "utf8"));
      // Over-cap SPEC with a movable block, but no specs/archive/ directory: the first
      // rotation creates its home instead of dying with a raw ENOENT at the archive write.
      const spec =
        `# SPEC\n${"filler\n".repeat(2065)}<!-- per-slug-workstreams:start -->\n` +
        `<!-- workstream:old:start -->\n${"old prose\n".repeat(10)}<!-- workstream:old:end -->\n<!-- per-slug-workstreams:end -->\n`;
      writeFileSync(join(dir, "SPEC.md"), spec);
      const run = spawnSync("bun", [copied, "archive"], { cwd: dir, encoding: "utf8" });
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
      expect(run.stdout).toContain("archived 1 oldest block(s)");
      const archive = readFileSync(join(dir, "specs", "archive", "workstreams.md"), "utf8");
      expect(archive).toContain("<!-- workstream:old:start -->");
      expect(archive).toContain("old prose");
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).not.toContain("old prose");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-anchors reports a directory at SPEC.md instead of a raw EISDIR stack", () => {
    const dir = scratch("spec-anchors-spec-dir-");
    try {
      const copied = join(dir, "script", "diag", "spec-anchors.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "diag", "spec-anchors.ts"), "utf8"));
      mkdirSync(join(dir, "SPEC.md"));
      const run = spawnSync("bun", [copied, "check"], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain("spec-anchors: SPEC.md is not a file");
      expect(`${run.stdout}${run.stderr}`).not.toContain("EISDIR");
      expect(`${run.stdout}${run.stderr}`).not.toContain("    at ");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-anchors reports a directory as the append content file and leaves SPEC.md unchanged", () => {
    const dir = scratch("spec-anchors-content-dir-");
    try {
      const copied = join(dir, "script", "diag", "spec-anchors.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "diag", "spec-anchors.ts"), "utf8"));
      const spec = "# SPEC\n<!-- per-slug-workstreams:start -->\n<!-- workstream:demo:start -->\n<!-- workstream:demo:end -->\n<!-- per-slug-workstreams:end -->\n";
      writeFileSync(join(dir, "SPEC.md"), spec);
      mkdirSync(join(dir, "content-dir"));
      const run = spawnSync("bun", [copied, "append", "demo", join(dir, "content-dir")], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain("content-dir is not a file");
      expect(`${run.stdout}${run.stderr}`).not.toContain("EISDIR");
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(spec);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-anchors reports a missing SPEC.md instead of a raw ENOENT stack", () => {
    const dir = scratch("spec-anchors-no-spec-");
    try {
      // spec-anchors resolves paths from its own location; copy it into a temp tree.
      const copied = join(dir, "script", "diag", "spec-anchors.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "diag", "spec-anchors.ts"), "utf8"));
      const run = spawnSync("bun", [copied, "check"], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain("spec-anchors: SPEC.md is missing");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-anchors reports a missing append content file and leaves SPEC.md unchanged", () => {
    const dir = scratch("spec-anchors-no-content-");
    try {
      const copied = join(dir, "script", "diag", "spec-anchors.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "diag", "spec-anchors.ts"), "utf8"));
      const spec = "# SPEC\n<!-- per-slug-workstreams:start -->\n<!-- workstream:demo:start -->\n<!-- workstream:demo:end -->\n<!-- per-slug-workstreams:end -->\n";
      writeFileSync(join(dir, "SPEC.md"), spec);
      const run = spawnSync("bun", [copied, "append", "demo", join(dir, "missing.md")], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain("missing.md is missing");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(spec);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-anchors still fails loudly on a looped SPEC.md", () => {
    const dir = scratch("spec-anchors-looped-spec-");
    try {
      const copied = join(dir, "script", "diag", "spec-anchors.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "diag", "spec-anchors.ts"), "utf8"));
      looped(join(dir, "SPEC.md"));
      const run = spawnSync("bun", [copied, "check"], { cwd: dir, encoding: "utf8" });
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
      expect(`${run.stdout}${run.stderr}`).not.toContain("SPEC.md is missing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rearm does not report a looped coordinator bin as skipped", () => {
    const dir = scratch("rearm-presence-");
    try {
      gitRepo(dir);
      const binPath = looped(join(dir, "packages", "coordinator", "bin", "coordinator"));
      mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true });
      writeFileSync(join(dir, ".goal-loop", "coordinator", "config.json"), "{}\n");
      writeFileSync(join(dir, "a.txt"), "x\n");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "initial"]);
      expect(lstatSync(binPath).isSymbolicLink()).toBe(true);
      const run = spawnSync("bun", [join(GATE_DIR, "diag", "rearm.ts")], { cwd: dir, encoding: "utf8" });
      expect(run.status).not.toBe(0);
      expect(run.stdout).not.toContain("skipped (no coordinator bin/config)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("gate CLIs under absent trees report instead of crashing", () => {
  test("wiring-audit prints FAIL lines and a full report when pinned targets are missing", () => {
    const dir = scratch("wiring-audit-absent-");
    try {
      // wiring-audit resolves ROOT from its own location; copy it into a tree with an empty
      // src/: every pattern/read target is proved absent (ENOENT), so each check must FAIL
      // in the report instead of the first pattern() statSync killing the run with a stack.
      const copied = join(dir, "script", "gate", "wiring-audit.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "gate", "wiring-audit.ts"), "utf8"));
      const run = spawnSync("bun", [copied], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(run.stdout).toMatch(/^FAIL\s+config-fields-consumed\s/m);
      expect(run.stdout).toMatch(/^FAIL\s+command-reset-context-registered\s/m);
      expect(run.stdout).toContain("wiring-audit:");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("wiring-audit still fails loudly on a looped pinned target", () => {
    const dir = scratch("wiring-audit-looped-");
    try {
      const copied = join(dir, "script", "gate", "wiring-audit.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "gate", "wiring-audit.ts"), "utf8"));
      looped(join(dir, "src", "plugin", "commands.ts"));
      const run = spawnSync("bun", [copied], { cwd: dir, encoding: "utf8" });
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
      expect(run.stdout).not.toContain("wiring-audit:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("src-read-lint reaches the stale-allowlist diagnosis when test/ is absent", () => {
    const dir = scratch("src-read-lint-absent-");
    try {
      // With no test/ directory every allowlist entry is stale; collectTestFiles must yield
      // no files so diagnose() can say so, instead of dying on readdirSync with a stack.
      const copied = join(dir, "script", "gate", "src-read-lint.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "gate", "src-read-lint.ts"), "utf8"));
      const run = spawnSync("bun", [copied], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("src-read lint: test/src inventory drifted:");
      expect(run.stderr).toContain("stale");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("src-read-lint still fails loudly on a looped test/ directory", () => {
    const dir = scratch("src-read-lint-looped-");
    try {
      const copied = join(dir, "script", "gate", "src-read-lint.ts");
      mkdirSync(join(copied, ".."), { recursive: true });
      writeFileSync(copied, readFileSync(join(GATE_DIR, "gate", "src-read-lint.ts"), "utf8"));
      looped(join(dir, "test"));
      const run = spawnSync("bun", [copied], { cwd: dir, encoding: "utf8" });
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("gate CLIs under absent src/package.json report instead of crashing", () => {
  const copied = (dir: string, name: string): string => {
    const target = join(dir, "script", "gate", name);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, readFileSync(join(GATE_DIR, "gate", name), "utf8"));
    return target;
  };
  const runCli = (script: string, dir: string, args: string[] = []) =>
    spawnSync("bun", [script, ...args], { cwd: dir, encoding: "utf8" });

  test("codequality reports a missing src/ instead of dying in the walk", () => {
    const dir = scratch("codequality-absent-");
    try {
      const run = runCli(copied(dir, "codequality.ts"), dir, ["check"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("codequality:");
      expect(run.stderr).toContain("src/");
      expect(run.stdout).not.toContain("codequality (value / cap)");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("codequality still fails loudly on a looped src/", () => {
    const dir = scratch("codequality-looped-");
    try {
      looped(join(dir, "src"));
      const run = runCli(copied(dir, "codequality.ts"), dir, ["check"]);
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
      expect(run.stdout).not.toContain("codequality (value / cap)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("codequality reports a regular file at src/ instead of dying in the walk", () => {
    const dir = scratch("codequality-src-file-");
    try {
      writeFileSync(join(dir, "src"), "not a directory");
      const run = runCli(copied(dir, "codequality.ts"), dir, ["check"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("codequality:");
      expect(run.stderr).toContain("src/");
      expect(run.stderr).toContain("is not a directory");
      expect(run.stdout).not.toContain("codequality (value / cap)");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOTDIR");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("version-pins reports a directory at package.json instead of a raw EISDIR stack", () => {
    const dir = scratch("version-pins-dir-package-");
    try {
      mkdirSync(join(dir, "package.json"));
      const run = runCli(copied(dir, "version-pins.ts"), dir);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("version-pins: package.json is not a file");
      expect(`${run.stdout}${run.stderr}`).not.toContain("EISDIR");
      expect(`${run.stdout}${run.stderr}`).not.toContain("    at ");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("version-pins reports a directory at a pin path as that pin missing", () => {
    const dir = scratch("version-pins-dir-pin-");
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
      mkdirSync(join(dir, "README.md"));
      const run = runCli(copied(dir, "version-pins.ts"), dir);
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain("README.md: missing file");
      expect(`${run.stdout}${run.stderr}`).not.toContain("EISDIR");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bloat-budget reports a directory at the caps path instead of an invalid-shape EISDIR line", () => {
    const dir = scratch("bloat-dir-caps-");
    try {
      const script = copied(dir, "bloat-budget.ts");
      mkdirSync(join(dir, "script", "gate", "bloat-budget.json"));
      const run = runCli(script, dir, ["check"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("bloat-budget: caps file is not a file");
      expect(`${run.stdout}${run.stderr}`).not.toContain("EISDIR");
      expect(`${run.stdout}${run.stderr}`).not.toContain("invalid shape");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("version-pins reports a missing package.json instead of crashing on the read", () => {
    const dir = scratch("version-pins-absent-");
    try {
      const run = runCli(copied(dir, "version-pins.ts"), dir);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("version-pins:");
      expect(run.stderr).toContain("package.json");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("version-pins still fails loudly on a looped package.json", () => {
    const dir = scratch("version-pins-looped-");
    try {
      looped(join(dir, "package.json"));
      const run = runCli(copied(dir, "version-pins.ts"), dir);
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("version-pins still fails loudly on a looped pin file instead of reporting it missing", () => {
    const dir = scratch("version-pins-looped-pin-");
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.2.3" }));
      looped(join(dir, "README.md"));
      const run = runCli(copied(dir, "version-pins.ts"), dir);
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("build --check reports a missing TUI entry instead of crashing in Bun.build, leaving no dist/ behind", () => {
    const dir = scratch("build-absent-src-");
    try {
      symlinkSync(join(GATE_DIR, "..", "..", "node_modules"), join(dir, "node_modules"));
      const run = runCli(copied(dir, "build.ts"), dir, ["--check"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("src/tui.tsx is missing");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
      expect(existsSync(join(dir, "dist"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("build --check still fails loudly on a looped src/", () => {
    const dir = scratch("build-looped-src-");
    try {
      symlinkSync(join(GATE_DIR, "..", "..", "node_modules"), join(dir, "node_modules"));
      looped(join(dir, "src"));
      const run = runCli(copied(dir, "build.ts"), dir, ["--check"]);
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("gate CLIs outside a git checkout / without package.json report instead of leaking stacks", () => {
  const copied = (dir: string, name: string): string => {
    const target = join(dir, "script", "gate", name);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, readFileSync(join(GATE_DIR, "gate", name), "utf8"));
    return target;
  };
  const runCli = (script: string, dir: string, args: string[] = []) =>
    spawnSync("bun", [script, ...args], { cwd: dir, encoding: "utf8" });

  test("secret-scan reports a failed git ls-files instead of a raw fatal stack outside a repo", () => {
    const dir = scratch("secret-scan-nongit-");
    try {
      const run = runCli(copied(dir, "secret-scan.ts"), dir);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("secret-scan:");
      expect(run.stderr).toContain("git ls-files failed");
      expect(`${run.stdout}${run.stderr}`).not.toContain("fatal:");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Command failed");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bloat-budget reports a failed git ls-files instead of a raw fatal stack outside a repo", () => {
    const dir = scratch("bloat-nongit-");
    try {
      const script = copied(dir, "bloat-budget.ts");
      writeFileSync(join(dir, "script", "gate", "bloat-budget.json"), readFileSync(join(GATE_DIR, "gate", "bloat-budget.json"), "utf8"));
      const run = runCli(script, dir, ["check"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("bloat-budget:");
      expect(run.stderr).toContain("git ls-files failed");
      expect(run.stdout).not.toContain("(value / cap)");
      expect(`${run.stdout}${run.stderr}`).not.toContain("fatal:");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Command failed");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bloat-budget still fails loudly on a looped changelog instead of reporting git failure", () => {
    const dir = scratch("bloat-looped-changelog-");
    try {
      gitRepo(dir);
      const script = copied(dir, "bloat-budget.ts");
      writeFileSync(join(dir, "script", "gate", "bloat-budget.json"), readFileSync(join(GATE_DIR, "gate", "bloat-budget.json"), "utf8"));
      looped(join(dir, "docs", "changelog.html"));
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "initial"]);
      const run = runCli(script, dir, ["check"]);
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
      expect(run.stdout).not.toContain("(value / cap)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-check reports a missing package.json instead of leaking raw npm errors", () => {
    const dir = scratch("spec-check-absent-");
    try {
      const run = runCli(copied(dir, "spec-check.ts"), dir);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("spec-check: package.json is missing");
      expect(`${run.stdout}${run.stderr}`).not.toContain("npm error");
      expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spec-check still fails loudly on a looped package.json", () => {
    const dir = scratch("spec-check-looped-");
    try {
      looped(join(dir, "package.json"));
      const run = runCli(copied(dir, "spec-check.ts"), dir);
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("gate/diag CLIs outside a git checkout report instead of leaking or silently passing", () => {
  // The tracked-file diag scripts import src/core/telemetry/todo-candidates.ts, so a
  // copied CLI needs that one closure file at its relative path to reach its git read.
  const copiedDiag = (dir: string, name: string): string => {
    const target = join(dir, "script", "diag", name);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, readFileSync(join(GATE_DIR, "diag", name), "utf8"));
    const closure = join(dir, "src", "core", "telemetry", "todo-candidates.ts");
    mkdirSync(join(closure, ".."), { recursive: true });
    writeFileSync(closure, readFileSync(join(GATE_DIR, "..", "src", "core", "telemetry", "todo-candidates.ts"), "utf8"));
    return target;
  };
  const runCli = (script: string, dir: string, args: string[] = []) =>
    spawnSync("bun", [script, ...args], { cwd: dir, encoding: "utf8" });

  test("invariant-sweep fails in a non-git cwd instead of silently reporting ok", () => {
    const dir = scratch("invariant-nongit-");
    try {
      const run = runCli(join(GATE_DIR, "gate", "invariant-sweep.ts"), dir);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("invariant-sweep: failed to evaluate:");
      expect(run.stderr).toContain("git change-set");
      expect(`${run.stdout}${run.stderr}`).not.toContain("invariant-sweep: ok");
      expect(`${run.stdout}${run.stderr}`).not.toContain("fatal:");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Command failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("collectTrackedTextFiles names a failed git ls-files instead of leaking the raw git error", () => {
    const dir = scratch("collect-nongit-");
    try {
      expect(() => collectTrackedTextFiles(dir)).toThrow("git ls-files failed");
      try {
        collectTrackedTextFiles(dir);
      } catch (error) {
        expect(String(error)).not.toContain("fatal:");
        expect(String(error)).not.toContain("Command failed");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("todo-triage-audit reports a failed git ls-files instead of a raw fatal stack outside a repo", () => {
    const dir = scratch("todo-triage-nongit-");
    try {
      const run = runCli(copiedDiag(dir, "todo-triage-audit.ts"), dir);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("todo-triage-audit:");
      expect(run.stderr).toContain("git ls-files failed");
      expect(`${run.stdout}${run.stderr}`).not.toContain("fatal:");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Command failed");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Bun v1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("docs-auto reports a non-git cwd instead of leaking a raw stack", () => {
    const dir = scratch("docs-auto-nongit-");
    try {
      // docs-auto resolves the repo from cwd before any file probe; outside a checkout that
      // rev-parse failure used to escape main() as a Bun stack with the raw git fatal.
      const run = runCli(join(GATE_DIR, "gate", "docs-auto.ts"), dir, ["probe-slug"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("docs-auto: not a git repo");
      expect(`${run.stdout}${run.stderr}`).not.toContain("fatal:");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Command failed");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Bun v1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("backlog-harvest reports a failed git ls-files instead of leaking raw git errors outside a repo", () => {
    const dir = scratch("backlog-harvest-nongit-");
    try {
      const run = runCli(copiedDiag(dir, "backlog-harvest.ts"), dir);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("backlog-harvest:");
      expect(run.stderr).toContain("git ls-files failed");
      expect(`${run.stdout}${run.stderr}`).not.toContain("fatal:");
      expect(`${run.stdout}${run.stderr}`).not.toContain("Command failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("boundary checks under a looped stack manifest", () => {
  // The repo checker is a real src/-graph check now, not the stack-detecting starter (the
  // scaffolded template below still is): with no src/ under cwd it fails closed, looped manifest
  // or not, instead of reporting a detected stack and exiting 0.
  test("script/check-boundaries.mjs fails closed when no src/ graph is found", () => {
    const dir = scratch("boundaries-presence-");
    try {
      looped(join(dir, "package.json"));
      const run = spawnSync(process.execPath, [join(GATE_DIR, "check-boundaries.mjs")], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("no src/ directory");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the scaffolded check-boundaries.mjs does the same", () => {
    const dir = scratch("boundaries-template-presence-");
    try {
      mkdirSync(join(dir, ".git"), { recursive: true });
      ensureMaintenanceScaffold(dir);
      looped(join(dir, "package.json"));
      const run = spawnSync(process.execPath, [join(dir, "script", "check-boundaries.mjs")], { cwd: dir, encoding: "utf8" });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("detected stack: js");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("e2e looped project", () => {
  test("a looped project dir fails with ELOOP, not a misleading does-not-exist", () => {
    const dir = scratch("e2e-presence-");
    try {
      const project = looped(join(dir, "project"));
      const run = spawnSync("bun", [join(GATE_DIR, "release", "e2e.ts"), project], { cwd: dir, encoding: "utf8" });
      expect(run.status).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("ELOOP");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tabs shape guards", () => {
  test("parseCliSessions throws on a non-array and salvages valid entries", () => {
    expect(() => parseCliSessions({})).toThrow(/invalid shape/);
    expect(() => parseCliSessions(null)).toThrow(/invalid shape/);
    const valid = { id: "ses_1", title: "one", directory: "/repo", updated: 123, projectId: "p1" };
    const sessions = parseCliSessions([
      valid,
      null,
      "x",
      { id: 1, title: "bad id", directory: "/repo", updated: 1 },
      { id: "ses_2", title: "bad updated", directory: "/repo", updated: "now" },
      { id: "ses_3", title: "nan updated", directory: "/repo", updated: Number.NaN },
      { id: "ses_4", directory: "/repo", updated: 1 },
      { id: "ses_5", title: "ok", directory: "/repo", updated: 2 },
    ]);
    expect(sessions).toEqual([
      valid,
      { id: "ses_5", title: "ok", directory: "/repo", updated: 2, projectId: "" },
    ]);
  });

  test("sortTabsNewestFirst orders by updated descending, ties keep input order, input untouched", () => {
    const tab = (id: string, updated: number) => ({ id, title: id, directory: "/repo", updated, projectId: "" });
    const input = [tab("ses_old", 100), tab("ses_new", 300), tab("ses_mid", 200), tab("ses_tie", 200)];
    expect(sortTabsNewestFirst(input).map((session) => session.id)).toEqual(["ses_new", "ses_mid", "ses_tie", "ses_old"]);
    expect(input.map((session) => session.id)).toEqual(["ses_old", "ses_new", "ses_mid", "ses_tie"]);
    expect(sortTabsNewestFirst([])).toEqual([]);
  });

  test("ApiSession salvage and statusOf degrade malformed entries to ?", () => {
    expect(parseApiSessions(undefined)).toEqual([]);
    expect(parseApiSessions({ id: "ses_1" })).toEqual([]);
    const kept = parseApiSessions([
      { id: "ses_1", time: { busy: 2, idle: 1 } },
      null,
      { id: 7 },
      "x",
    ]);
    expect(kept.map((session) => session.id)).toEqual(["ses_1"]);
    const asSession = (value: unknown) => value as Parameters<typeof statusOf>[0];
    expect(statusOf(undefined)).toBe("?");
    expect(statusOf(asSession({ id: "ses_1" }))).toBe("?");
    expect(statusOf(asSession({ id: "ses_1", time: null }))).toBe("?");
    expect(statusOf(asSession({ id: "ses_1", time: { busy: "2", idle: 1 } }))).toBe("?");
    expect(statusOf(asSession({ id: "ses_1", time: { busy: 2, idle: 1 } }))).toBe("BUSY");
    expect(statusOf(asSession({ id: "ses_1", time: { busy: 1, idle: 2 }, outcome: 42 }))).toBe("idle");
    expect(statusOf(asSession({ id: "ses_1", time: { busy: 1, idle: 2 }, outcome: "failed" }))).toBe("FAILED");
  });

  test("servicePassword shape-guards null roots and non-string passwords; absent stays undefined", async () => {
    const dir = scratch("tabs-password-shape-");
    const prevHome = process.env.HOME;
    const prevPassword = process.env.OPENCODE_PASSWORD;
    const prevWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
    try {
      delete process.env.OPENCODE_PASSWORD;
      process.env.HOME = dir;
      const mod = (await import("../../script/diag/tabs.ts")) as { servicePassword?: () => string | undefined };
      const servicePassword = mod.servicePassword!;
      const file = join(dir, ".config", "opencode", "service.json");
      mkdirSync(join(file, ".."), { recursive: true });
      // Absent is silent.
      expect(servicePassword()).toBeUndefined();
      expect(warnings).toEqual([]);
      writeFileSync(file, "null");
      expect(servicePassword()).toBeUndefined();
      writeFileSync(file, JSON.stringify({ password: 42 }));
      expect(servicePassword()).toBeUndefined();
      writeFileSync(file, JSON.stringify(["not", "a", "record"]));
      expect(servicePassword()).toBeUndefined();
      writeFileSync(file, JSON.stringify({ password: "secret" }));
      expect(servicePassword()).toBe("secret");
      writeFileSync(file, JSON.stringify({ password: "" }));
      expect(servicePassword()).toBe("");
    } finally {
      console.warn = prevWarn;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevPassword === undefined) delete process.env.OPENCODE_PASSWORD;
      else process.env.OPENCODE_PASSWORD = prevPassword;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("servicePassword warns once per process for an invalid shape", () => {
    const home = scratch("tabs-password-warn-");
    const script = join(home, "probe.ts");
    const tabsPath = join(GATE_DIR, "diag", "tabs.ts");
    writeFileSync(script, `import { servicePassword } from ${JSON.stringify(tabsPath)};\nconsole.log(String(servicePassword()));\nconsole.log(String(servicePassword()));\n`);
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(join(home, ".config", "opencode", "service.json"), JSON.stringify({ password: 42 }));
    const env: Record<string, string | undefined> = { ...process.env, HOME: home };
    delete env.OPENCODE_PASSWORD;
    const run = spawnSync("bun", [script], { cwd: home, encoding: "utf8", env });
    try {
      expect(run.status).toBe(0);
      expect(run.stdout).toBe("undefined\nundefined\n");
      expect(run.stderr.match(/service\.json.*invalid shape/g)).toHaveLength(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("readModelCatalog shape guards", () => {
  const writeCatalog = (home: string, body: string): string => {
    const file = join(home, ".local", "state", "opencode", "model.json");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, body);
    return file;
  };

  test("corrupt JSON, non-record roots, and wrong-typed fields throw invalid shape with the path", () => {
    const dir = scratch("model-catalog-shape-");
    try {
      const corrupt = writeCatalog(dir, "{not json");
      expect(() => readModelCatalog(dir)).toThrow(/invalid shape/);
      expect(() => readModelCatalog(dir)).toThrow(corrupt);
      writeCatalog(dir, "[]");
      expect(() => readModelCatalog(dir)).toThrow(/invalid shape/);
      writeCatalog(dir, JSON.stringify({ recent: "opencode/x" }));
      expect(() => readModelCatalog(dir)).toThrow(/invalid shape/);
      writeCatalog(dir, JSON.stringify({ variant: [] }));
      expect(() => readModelCatalog(dir)).toThrow(/invalid shape/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("bad recent and variant entries are dropped, never rendered undefined/undefined", () => {
    const dir = scratch("model-catalog-salvage-");
    try {
      writeCatalog(
        dir,
        JSON.stringify({
          recent: [
            { providerID: "opencode", modelID: "hy4-flash-free" },
            { providerID: 1, modelID: "x" },
            { modelID: "no-provider" },
            null,
            "junk",
          ],
          variant: { "opencode/hy4-flash-free": "high", "bad/one": 42, "bad/two": null },
        }),
      );
      const catalog = readModelCatalog(dir);
      expect(catalog).toEqual({
        recent: [{ providerID: "opencode", modelID: "hy4-flash-free" }],
        variants: { "opencode/hy4-flash-free": "high" },
      });
      expect(JSON.stringify(catalog)).not.toContain("undefined/undefined");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Presence-unknown probes for script/gate + script/diag: `existsSync` follows
 * symlinks, so a looped path (ELOOP) reads as absent — docs-auto moved SPEC blocks
 * out before failing on the archive, docs-watch silently skipped looped watch
 * paths, backlog-harvest rename-replaced a looped ledger, clear-caches reported a
 * looped cache "already absent"/verified-clean, and the read-only tools reported
 * empty/missing instead of failing loudly. Only ENOENT/ENOTDIR prove absence.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLedger, saveLedger } from "../../script/diag/backlog-harvest.ts";
import { loadArtifacts } from "../../script/diag/diagnostics-summary.ts";
import { readModelCatalog } from "../../script/diag/model-switch.ts";
import { clearCaches, presentOrUnknown, type CacheFs } from "../../script/diag/clear-caches.ts";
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
});

describe("gate CLI looped paths fail before side effects", () => {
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

  test("rearm does not report a looped coordinator bin as skipped", () => {
    const dir = scratch("rearm-presence-");
    try {
      gitRepo(dir);
      const binPath = looped(join(dir, "packages", "coordinator", "bin", "coordinator"));
      mkdirSync(join(dir, ".term", "coordinator"), { recursive: true });
      writeFileSync(join(dir, ".term", "coordinator", "config.json"), "{}\n");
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

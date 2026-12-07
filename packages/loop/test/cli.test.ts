import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(cwd: string, args: string[]): RunResult {
  const result = spawnSync("bun", [CLI, ...args], { cwd, encoding: "utf8", timeout: 30_000 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function withTmpDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loop-cli-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("loop CLI argument validation", () => {
  test("init --min abc fails before writing any config", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["init", "--parent", "ses_x", "--min", "abc"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("--min needs a number");
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(false);
    });
  });

  test("init --parent followed by another known flag fails instead of swallowing it", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["init", "--parent", "--min", "3"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("--parent needs a value");
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(false);
    });
  });

  test("init --parent ses_x succeeds and writes config", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["init", "--parent", "ses_x"]);
      expect(run.status).toBe(0);
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(true);
    });
  });

  test("compact --keep abc and compact --bogus fail instead of reporting success", () => {
    withTmpDir((dir) => {
      expect(runCli(dir, ["init", "--parent", "ses_x"]).status).toBe(0);
      const keepRun = runCli(dir, ["compact", "--keep", "abc"]);
      expect(keepRun.status).toBe(1);
      expect(keepRun.stderr).toContain("--keep needs a number");
      const bogusRun = runCli(dir, ["compact", "--bogus"]);
      expect(bogusRun.status).toBe(1);
      expect(bogusRun.stderr).toContain("unknown flag: --bogus");
    });
  });

  test("status rejects extra arguments", () => {
    withTmpDir((dir) => {
      expect(runCli(dir, ["init", "--parent", "ses_x"]).status).toBe(0);
      const run = runCli(dir, ["status", "extra-junk"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("status takes no arguments");
    });
  });

  test("free text may contain --words once text has begun, but not as the first token", () => {
    withTmpDir((dir) => {
      expect(runCli(dir, ["init", "--parent", "ses_x"]).status).toBe(0);
      const added = runCli(dir, ["add", "hello", "--bogus", "world"]);
      expect(added.status).toBe(0);
      expect(added.stdout).toContain("added");
      expect(added.stdout).toContain("hello --bogus world");
      const rejected = runCli(dir, ["add", "--bogus", "hello"]);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain("unknown flag: --bogus");
    });
  });

  test("init with a duplicate --parent fails before writing any config", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["init", "--parent", "ses_a", "--parent", "ses_b"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("given twice");
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(false);
    });
  });

  test("help with extra arguments fails instead of printing usage", () => {
    withTmpDir((dir) => {
      for (const args of [["--help", "extra"], ["help", "extra"], ["-h", "--bogus"]]) {
        const run = runCli(dir, args);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain("must be the only argument");
      }
    });
  });

  test("sole --help prints usage and exits 0", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["--help"]);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("loop — a queue");
    });
  });

  test("an unknown command in a fresh dir reports usage, not a config error", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["nosuchcmd"]);
      expect(run.status).toBe(1);
      expect(run.stdout).toContain("loop — a queue");
      expect(run.stdout + run.stderr).not.toContain("no config");
    });
  });
});

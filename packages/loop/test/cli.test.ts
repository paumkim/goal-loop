import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  test("--version and version print the package version; extra arguments exit 1", () => {
    withTmpDir((dir) => {
      const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string };
      for (const args of [["--version"], ["version"]]) {
        const run = runCli(dir, args);
        expect(run.status).toBe(0);
        expect(run.stdout).toContain(`loop ${pkg.version}`);
      }
      const extra = runCli(dir, ["--version", "extra"]);
      expect(extra.status).toBe(1);
      expect(extra.stderr).toContain("--version must be the only argument");
    });
  });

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

  test("init --parent followed by an unknown flag fails instead of swallowing it", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["init", "--parent", "--bogus"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("--parent needs a value");
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(false);
    });
  });

  test("numeric and string valued flags followed by an unknown flag fail instead of swallowing it", () => {
    withTmpDir((dir) => {
      for (const [args, message] of [
        [["init", "--parent", "ses_x", "--min", "--bogus"], "--min needs a value"],
        [["init", "--parent", "ses_x", "--agent", "--bogus"], "--agent needs a value"],
        [["status", "--dir", "--bogus"], "--dir needs a value"],
      ] as const) {
        const run = runCli(dir, [...args]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain(message);
      }
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(false);
    });
  });

  test("init --parent ses_x succeeds and writes config and an empty queue", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["init", "--parent", "ses_x"]);
      expect(run.status).toBe(0);
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(true);
      const queuePath = join(dir, ".goal-loop", "loop", "queue.jsonl");
      expect(existsSync(queuePath)).toBe(true);
      expect(readFileSync(queuePath, "utf8")).toBe("");
    });
  });

  test("init starts a new loop after stop", () => {
    withTmpDir((dir) => {
      expect(runCli(dir, ["init", "--parent", "ses_x"]).status).toBe(0);
      expect(runCli(dir, ["add", "goal one"]).status).toBe(0);
      expect(runCli(dir, ["stop"]).status).toBe(0);
      expect(runCli(dir, ["status"]).stdout).toContain("(stopped)");
      expect(runCli(dir, ["init", "--parent", "ses_x"]).status).toBe(0);
      const status = runCli(dir, ["status"]);
      expect(status.status).toBe(0);
      expect(status.stdout).not.toContain("(stopped)");
    });
  });

  test("init repointing to a new parent preserves a live queue", () => {
    withTmpDir((dir) => {
      expect(runCli(dir, ["init", "--parent", "ses_x"]).status).toBe(0);
      expect(runCli(dir, ["add", "goal one"]).status).toBe(0);
      expect(runCli(dir, ["init", "--parent", "ses_y"]).status).toBe(0);
      const status = runCli(dir, ["status"]);
      expect(status.status).toBe(0);
      expect(status.stdout).toContain("queued=1");
      expect(status.stdout).not.toContain("(stopped)");
    });
  });

  test("init starts a new loop after the maxLoops cap is reached", () => {
    withTmpDir((dir) => {
      expect(runCli(dir, ["init", "--parent", "ses_x", "--max-loops", "1"]).status).toBe(0);
      const queueDir = join(dir, ".goal-loop", "loop");
      mkdirSync(queueDir, { recursive: true });
      writeFileSync(
        join(queueDir, "queue.jsonl"),
        JSON.stringify({ id: "deadbeef", text: "old goal", state: "done", at: 1, summary: "finished" }) + "\n",
      );
      const before = runCli(dir, ["status"]);
      expect(before.stdout).toContain("completed=1/1");
      expect(before.stdout).toContain("(complete)");
      expect(runCli(dir, ["init", "--parent", "ses_y", "--max-loops", "1"]).status).toBe(0);
      const status = runCli(dir, ["status"]);
      expect(status.status).toBe(0);
      expect(status.stdout).toContain("completed=0/1");
      expect(status.stdout).not.toContain("(complete)");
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

  test("a flag that only applies to another command fails instead of being silently dropped", () => {
    withTmpDir((dir) => {
      for (const [args, message] of [
        [["status", "--parent", "ses_x"], "--parent only applies to init and start"],
        [["compact", "--parent", "ses_x"], "--parent only applies to init and start"],
        [["add", "--min", "3", "goal text"], "--min only applies to init and start"],
        [["start", "objective", "--keep", "5", "--parent", "ses_x"], "--keep only applies to compact"],
        [["init", "--parent", "ses_x", "--keep", "5"], "--keep only applies to compact"],
      ] as Array<[string[], string]>) {
        const run = runCli(dir, args);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain(message);
      }
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(false);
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

  test("init accepts --flag=value for --parent and numeric flags, keeping later = in the value", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["init", "--parent=ses_x", "--min=2", "--max-loops=7", "--agent=planner=fast"]);
      expect(run.status).toBe(0);
      const cfg = JSON.parse(readFileSync(join(dir, ".goal-loop", "loop", "config.json"), "utf8")) as {
        parent: string;
        minQueue: number;
        maxLoops: number;
        plannerAgent: string;
      };
      expect(cfg.parent).toBe("ses_x");
      expect(cfg.minQueue).toBe(2);
      expect(cfg.maxLoops).toBe(7);
      expect(cfg.plannerAgent).toBe("planner=fast");
      expect(runCli(dir, ["compact", "--keep=1"]).status).toBe(0);
      const added = runCli(dir, ["add", "hello", "--bogus=x", "world"]);
      expect(added.status).toBe(0);
      expect(added.stdout).toContain("hello --bogus=x world");
    });
  });

  test("--flag=value gets the same refusals as the space form", () => {
    withTmpDir((dir) => {
      for (const [args, message] of [
        [["init", "--parent="], "--parent needs a value"],
        [["init", "--parent", "ses_x", "--min="], "--min needs a value"],
        [["init", "--parent", "ses_x", "--min=--bogus"], "--min needs a number"],
        [["init", "--parent", "ses_a", "--parent=ses_b"], "--parent given twice"],
        [["init", "--parent=ses_x", "--keep=5"], "--keep only applies to compact"],
        [["status", "--parent=ses_x"], "--parent only applies to init and start"],
      ] as const) {
        const run = runCli(dir, [...args]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain(message);
      }
      expect(existsSync(join(dir, ".goal-loop", "loop", "config.json"))).toBe(false);
    });
  });

  test("whitespace-only flag values fail instead of being taken as parent, min, or dir", () => {
    withTmpDir((dir) => {
      for (const [args, message] of [
        [["init", "--parent", "   "], "--parent needs a value"],
        [["init", "--parent=   "], "--parent needs a value"],
        [["init", "--parent", "ses_x", "--min", "   "], "--min needs a value"],
        [["init", "--parent", "ses_x", "--min= "], "--min needs a value"],
        [["status", "--dir", " "], "--dir needs a value"],
      ] as const) {
        const run = runCli(dir, [...args]);
        expect(run.status, args.join(" ")).toBe(1);
        expect(run.stderr).toContain(message);
      }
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

  test("sole --help prints usage and exits 0, and the usage lists help itself", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["--help"]);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("loop — a queue");
      expect(run.stdout).toContain("stop (alias clear)");
      expect(run.stdout).toContain("help (-h/--help)");
    });
  });

  test("bare help prints usage and exits 0", () => {
    withTmpDir((dir) => {
      const run = runCli(dir, ["help"]);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("help (-h/--help)");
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

#!/usr/bin/env bun
/**
 * coordinator-bench: reproducible timing harness for read-only coordinator commands.
 *
 * Why this exists
 *   The coordinator keeps one lease record per task. With hundreds of historic leases, a
 *   shell loop that spawns `jq` (or `git`) once per lease turns a 30 ms status call into a
 *   multi-second one. This harness builds a synthetic repo with a configurable number of
 *   leases and reports the median wall-clock time of the read-only commands, so a change
 *   to the binary can be judged by numbers rather than by inspection.
 *
 * Usage
 *   bun script/diag/coordinator-bench.ts [--coordinator <path>] [--leases N] [--runs N]
 *
 * Output is a single JSON object on stdout:
 *   { coordinator, leases, runs, timings: { <command>: <median ms> }, ok }
 *
 * The fixture never touches the caller's repo or its coordinator state.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const args = process.argv.slice(2);

const USAGE = "usage: bun script/diag/coordinator-bench.ts [--coordinator <path>] [--leases N] [--runs N]";

function usageExit(): never {
  console.error(USAGE);
  process.exit(2);
}

if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
  console.log(USAGE);
  process.exit(0);
}

// Allowlist parse loop (space form only): an unknown flag, a positional, a flag-like or empty
// value, or an `--leases=5`-style token is a usage error exit 2, never a stack or a silent default.
let coordinatorArg = join(REPO, "packages", "coordinator", "bin", "coordinator");
let leasesArg = "700";
let runsArg = "3";
const seenFlags = new Set<string>();
for (let i = 0; i < args.length; i++) {
  const name = args[i]!;
  if (name !== "--coordinator" && name !== "--leases" && name !== "--runs") usageExit();
  if (seenFlags.has(name)) usageExit();
  seenFlags.add(name);
  const value = args[i + 1];
  if (value === undefined || value.trim() === "" || value.startsWith("-")) usageExit();
  if (name === "--coordinator") coordinatorArg = value;
  else if (name === "--leases") leasesArg = value;
  else runsArg = value;
  i++;
}

const coordinator = resolve(coordinatorArg);
const leases = Number(leasesArg);
const runs = Number(runsArg);
if (!Number.isInteger(leases) || leases < 1) usageExit();
if (!Number.isInteger(runs) || runs < 1) usageExit();

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "bench",
  GIT_AUTHOR_EMAIL: "bench@example.com",
  GIT_COMMITTER_NAME: "bench",
  GIT_COMMITTER_EMAIL: "bench@example.com",
};

const git = (cwd: string, gitArgs: string[]) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-C", cwd, ...gitArgs], { env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${gitArgs.join(" ")} failed: ${r.stderr}`);
};

const dir = mkdtempSync(join(tmpdir(), "coordinator-bench-"));
let ok = false;
const timings: Record<string, number> = {};
const statuses: Record<string, number> = {};

try {
  git(dir, ["init", "-q", "-b", "dev"]);
  writeFileSync(join(dir, "README.md"), "fixture\n");
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true });
  writeFileSync(join(dir, ".goal-loop", "coordinator", "config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n');
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "fixture"]);

  // One live lease with a real worktree (so dirty_count runs a real git status) and N-1
  // historic done leases with no worktree (the common case in a long-lived repo).
  git(dir, ["worktree", "add", "-q", "-b", "wt/bench-live", join(dir, "worktree", "wt-bench-live")]);
  const record = (index: number, status: string, worktree: string, submitted?: string) => ({
    agent: "bench",
    paths: ".",
    branch: `wt/bench-${index}`,
    worktree,
    status,
    createdAt: "2026-11-01T00:00:00+00:00",
    ...(submitted ? { submittedAt: submitted } : {}),
  });
  const state: Record<string, unknown> = {
    version: 1,
    leases: { "bench-live": record(0, "claimed", "worktree/wt-bench-live", "2026-11-01T01:00:00+00:00") },
    mergeLock: null,
  };
  for (let i = 1; i < leases; i++) {
    (state.leases as Record<string, unknown>)[`bench-done-${String(i).padStart(5, "0")}`] = record(
      i,
      "done",
      `worktree/wt-bench-done-${String(i).padStart(5, "0")}`,
      "2026-11-01T01:00:00+00:00",
    );
  }
  writeFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), `${JSON.stringify(state)}\n`);

  const commands: Array<[string, string[]]> = [
    ["status", ["status", "--json"]],
    ["statusAll", ["status", "--json", "--all"]],
    ["queue", ["queue"]],
    ["doctor", ["doctor", "--json"]],
    ["doctorQuick", ["doctor", "--json", "--quick"]],
  ];
  for (const [name, cmd] of commands) {
    const times: number[] = [];
    let lastStatus = -1;
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      const r = spawnSync(coordinator, cmd, { cwd: dir, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      times.push(performance.now() - start);
      lastStatus = r.status ?? -1;
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] ?? times[0] ?? 0;
    timings[name] = Math.round(median * 100) / 100;
    statuses[name] = lastStatus;
  }
  // A benchmark whose commands all failed is not a green run: derive ok from the exit
  // statuses collected above (a signal-killed spawn is recorded as -1).
  ok = Object.values(statuses).every((s) => s === 0);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(JSON.stringify({ coordinator, leases, runs, timings, statuses, ok }));
process.exitCode = ok ? 0 : 1;

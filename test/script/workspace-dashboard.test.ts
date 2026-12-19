/**
 * Unit tests for the workspace dashboard's pure surface plus discovery.
 * Importing the diag module has no side effects (main runs only under
 * import.meta.main), so no git collection happens in these tests except the
 * explicit collectRepo case over a scratch repo.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  collectRepo,
  countWorktrees,
  defaultRoots,
  discoverRepos,
  displayNameFor,
  parseArgs,
  parseGitStatus,
  parseIntervalMs,
  parseLastCommit,
  readRepoLeases,
  relativeAgeText,
  renderDashboard,
  sortReposByAttention,
  summarizeCoordinatorState,
  truncateVisible,
  visibleLength,
  type RepoSnapshot,
} from "../../script/diag/workspace-dashboard.ts";

const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "goal-workspace-dashboard-"));
  scratchDirs.push(dir);
  return dir;
};

const repo = (extra: Partial<RepoSnapshot> = {}): RepoSnapshot => ({
  displayName: "demo",
  path: "/tmp/demo",
  branch: "dev",
  upstream: "origin/dev",
  ahead: 0,
  behind: 0,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicted: 0,
  lastCommitAtMs: null,
  lastCommitSha: "",
  lastCommitSubject: "",
  worktreeCount: 1,
  leases: [],
  error: "",
  ...extra,
});

describe("parseGitStatus", () => {
  test("reads branch, ahead/behind, and per-kind counts from porcelain v1", () => {
    const parsed = parseGitStatus(
      ["## dev...origin/dev [ahead 2, behind 1]", "M  staged.ts", " M unstaged.ts", "MM both.ts", "?? fresh.ts", "UU clashing.ts"].join("\n"),
    );
    expect(parsed.branch).toBe("dev");
    expect(parsed.upstream).toBe("origin/dev");
    expect(parsed.ahead).toBe(2);
    expect(parsed.behind).toBe(1);
    expect(parsed.staged).toBe(2);
    expect(parsed.unstaged).toBe(2);
    expect(parsed.untracked).toBe(1);
    expect(parsed.conflicted).toBe(1);
  });

  test("behind-only and commit-less headers parse without inventing counts", () => {
    expect(parseGitStatus("## main...origin/main [behind 3]\n").behind).toBe(3);
    const fresh = parseGitStatus("## No commits yet on main\n?? a.ts\n");
    expect(fresh.branch).toBe("main");
    expect(fresh.untracked).toBe(1);
    expect(parseGitStatus("## HEAD (no branch)\n").branch).toBe("(detached)");
  });
});

describe("parseLastCommit / countWorktrees / relativeAgeText", () => {
  test("parses the tab-separated log line and tolerates empty output", () => {
    expect(parseLastCommit("1700000000\tabc1234\tfix the thing")).toEqual({
      atMs: 1_700_000_000_000,
      sha: "abc1234",
      subject: "fix the thing",
    });
    expect(parseLastCommit("")).toEqual({ atMs: null, sha: "", subject: "" });
  });

  test("counts worktree porcelain headers", () => {
    expect(countWorktrees("worktree /a\nHEAD x\n\nworktree /b\nHEAD y\n")).toBe(2);
    expect(countWorktrees("")).toBe(0);
  });

  test("ages render at the honest grain", () => {
    const now = 1_800_000_000_000;
    expect(relativeAgeText(null, now)).toBe("never");
    expect(relativeAgeText(now, now)).toBe("just now");
    expect(relativeAgeText(now - 45_000, now)).toBe("45s ago");
    expect(relativeAgeText(now - 3 * 60_000, now)).toBe("3m ago");
    expect(relativeAgeText(now - 2 * 3_600_000, now)).toBe("2h ago");
    expect(relativeAgeText(now - 5 * 86_400_000, now)).toBe("5d ago");
  });
});

describe("summarizeCoordinatorState", () => {
  test("keeps active leases newest-first and drops done history", () => {
    const leases = summarizeCoordinatorState({
      leases: {
        old: { status: "done", agent: "a", activityAt: "2026-01-02T00:00:00Z" },
        fresh: { status: "claimed", agent: "build", activity: "building", activityAt: "2026-01-03T00:00:00Z" },
        queued: { status: "submitted", agent: "scout", submittedAt: "2026-01-01T00:00:00Z" },
      },
    });
    expect(leases.map((lease) => lease.slug)).toEqual(["fresh", "queued"]);
    expect(leases[0]).toMatchObject({ agent: "build", activity: "building" });
  });

  test("tolerates non-state shapes", () => {
    expect(summarizeCoordinatorState(null)).toEqual([]);
    expect(summarizeCoordinatorState({ leases: "nope" })).toEqual([]);
    expect(summarizeCoordinatorState({ leases: { broken: 42 } })).toEqual([]);
  });
});

describe("sortReposByAttention", () => {
  test("conflicts, then active leases, then dirty, then unpushed, then clean", () => {
    const clean = repo({ displayName: "clean" });
    const unpushed = repo({ displayName: "unpushed", ahead: 1 });
    const leased = repo({ displayName: "leased", leases: [{ slug: "s", status: "claimed", agent: "a", updatedAtMs: 1, activity: "" }] });
    const dirty = repo({ displayName: "dirty", unstaged: 2 });
    const conflicted = repo({ displayName: "clash", conflicted: 1 });
    const sorted = sortReposByAttention([clean, unpushed, leased, dirty, conflicted]);
    expect(sorted.map((r) => r.displayName)).toEqual(["clash", "leased", "dirty", "unpushed", "clean"]);
  });

  test("equal attention and recency ties use code-unit order", () => {
    const sorted = sortReposByAttention([repo({ displayName: "apple" }), repo({ displayName: "Zebra" })]);
    expect(sorted.map((r) => r.displayName)).toEqual(["Zebra", "apple"]);
  });
});

describe("renderDashboard", () => {
  const snapshot = {
    roots: ["/home/pauk/Projects"],
    collectedAtMs: 1_800_000_000_000,
    repos: [
      repo({
        displayName: "goal-loop",
        unstaged: 2,
        untracked: 1,
        ahead: 2,
        lastCommitAtMs: 1_800_000_000_000 - 180_000,
        lastCommitSubject: "fix tabs roster rendering for wide terminals everywhere",
        leases: [{ slug: "workspace-dashboard", status: "claimed", agent: "build", updatedAtMs: 1_800_000_000_000, activity: "building the dashboard" }],
      }),
      repo({ displayName: "arc", branch: "main" }),
    ],
  };

  test("shows header counts, repo status, sync state, and lease lines", () => {
    const rendered = renderDashboard(snapshot, { width: 100, color: false });
    expect(rendered).toContain("Workspace dashboard");
    expect(rendered).toContain("2 repos · 1 dirty · 0 conflicts · 1 active leases · 1 unpushed");
    expect(rendered).toContain("goal-loop");
    expect(rendered).toContain("dirty");
    expect(rendered).toContain("~2 mod");
    expect(rendered).toContain("?1 new");
    expect(rendered).toContain("↑2");
    expect(rendered).toContain("3m ago");
    expect(rendered).toContain("└ workspace-dashboard [claimed] build — building the dashboard");
    expect(rendered).not.toContain("\x1b[");
  });

  test("truncates every line to the terminal width, ANSI included", () => {
    for (const width of [40, 60]) {
      const rendered = renderDashboard(snapshot, { width, color: true });
      for (const line of rendered.split("\n")) expect(visibleLength(line)).toBeLessThanOrEqual(width);
    }
    expect(truncateVisible("\x1b[31mabcdef\x1b[0m", 3)).toBe("\x1b[31mabc\x1b[0m");
  });

  test("windows the body to maxLines and marks the scroll position", () => {
    const rendered = renderDashboard(snapshot, { width: 100, color: false, maxLines: 6, nextRefreshInSec: 2 });
    const lines = rendered.split("\n");
    expect(lines.length).toBeLessThanOrEqual(6);
    expect(lines.at(-1)).toContain("q quit");
    expect(rendered).toContain("refresh in 2s");
  });
});

describe("discoverRepos", () => {
  test("finds repos at depth 1 and 2, skips hidden/vendor dirs, and does not descend into a repo", () => {
    const root = scratch();
    const markRepo = (dir: string) => {
      mkdirSync(join(dir, ".git"), { recursive: true });
      mkdirSync(join(dir, "nested"), { recursive: true });
      mkdirSync(join(dir, "nested", ".git"), { recursive: true });
    };
    markRepo(join(root, "alpha"));
    markRepo(join(root, "group", "beta"));
    mkdirSync(join(root, "plain"), { recursive: true });
    mkdirSync(join(root, ".hidden", ".git"), { recursive: true });
    mkdirSync(join(root, "node_modules", "pkg", ".git"), { recursive: true });
    const found = discoverRepos([root]);
    expect(found.map((path) => basename(path))).toEqual(["alpha", "beta"]);
    expect(found.some((path) => path.includes("nested"))).toBe(false);
  });

  test("exclude names and the root-itself case", () => {
    const root = scratch();
    mkdirSync(join(root, ".git"), { recursive: true });
    expect(discoverRepos([root])).toEqual([root]);
    const other = scratch();
    mkdirSync(join(other, "skipme", ".git"), { recursive: true });
    mkdirSync(join(other, "keep", ".git"), { recursive: true });
    expect(discoverRepos([other], { exclude: new Set(["skipme"]) }).map((path) => basename(path))).toEqual(["keep"]);
  });

  test("limit selects repositories in code-unit order", () => {
    const root = scratch();
    mkdirSync(join(root, "apple", ".git"), { recursive: true });
    mkdirSync(join(root, "Zebra", ".git"), { recursive: true });
    expect(discoverRepos([root], { limit: 1 }).map((path) => basename(path))).toEqual(["Zebra"]);
  });

  test("displayNameFor relativizes nested repos to their root", () => {
    expect(displayNameFor("/ws/group/beta", ["/ws"])).toBe("group/beta");
    expect(displayNameFor("/elsewhere/beta", ["/ws"])).toBe("beta");
  });
});

describe("collectRepo + readRepoLeases over a scratch repo", () => {
  test("collects branch/status/commit and the repo's active leases", async () => {
    const dir = join(scratch(), "demo");
    mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true });
    const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    expect(git("init", "-q", "-b", "main").status).toBe(0);
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "Dashboard Test");
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    expect(git("add", "a.ts").status).toBe(0);
    expect(git("commit", "-qm", "initial").status).toBe(0);
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(dir, "b.ts"), "export const b = 1;\n");
    writeFileSync(
      join(dir, ".goal-loop", "coordinator", "state.json"),
      JSON.stringify({ leases: { live: { status: "claimed", agent: "build", activity: "working" } } }),
    );

    const collected = await collectRepo(dir, "demo");
    expect(collected.branch).toBe("main");
    expect(collected.unstaged).toBe(1);
    expect(collected.untracked).toBe(2); // b.ts + .goal-loop/ (state is not ignored in a fresh repo)
    expect(collected.lastCommitSubject).toBe("initial");
    expect(collected.worktreeCount).toBe(1);
    expect(collected.error).toBe("");
    expect(readRepoLeases(dir)[0]?.slug).toBe("live");
  });

  test("a non-repo path reports an error instead of a phantom clean repo", async () => {
    const collected = await collectRepo(scratch(), "nowhere");
    expect(collected.error).toBe("git status failed");
  });
});

describe("defaultRoots", () => {
  test("inside a repo (or its worktree) the root is the repo's parent; outside any repo it is the cwd", () => {
    const root = scratch();
    const repoDir = join(root, "demo");
    mkdirSync(join(repoDir, "sub"), { recursive: true });
    expect(spawnSync("git", ["-C", repoDir, "init", "-q"]).status).toBe(0);
    expect(defaultRoots(join(repoDir, "sub"))).toEqual([root]);
    // A linked worktree resolves through the common dir to the main repo's parent.
    const wtDir = join(root, "wt-demo");
    expect(spawnSync("git", ["-C", repoDir, "worktree", "add", "-q", wtDir]).status).toBe(0);
    expect(defaultRoots(wtDir)).toEqual([root]);
    const plain = join(scratch(), "plain");
    mkdirSync(plain, { recursive: true });
    expect(defaultRoots(plain)).toEqual([plain]);
  });
});

describe("parseArgs / parseIntervalMs", () => {
  test("intervals parse units and clamp to the minimum", () => {
    expect(parseIntervalMs("500ms")).toBe(500);
    expect(parseIntervalMs("2s")).toBe(2000);
    expect(parseIntervalMs("1m")).toBe(60_000);
    expect(parseIntervalMs("1")).toBe(500);
    expect(parseIntervalMs("bogus")).toBe(3000);
  });

  test("roots, excludes, and config defaults combine", () => {
    const opts = parseArgs(["--root", "/a,/b", "--exclude", "skipme", "--interval", "5s", "--once"], { exclude: ["fromconfig"] }, "/cwd");
    expect(opts.roots).toEqual(["/a", "/b"]);
    expect([...opts.exclude].sort()).toEqual(["fromconfig", "skipme"]);
    expect(opts.intervalMs).toBe(5000);
    expect(opts.once).toBe(true);
    expect(parseArgs([], { roots: ["/cfg"] }, "/cwd").roots).toEqual(["/cfg"]);
    expect(() => parseArgs(["--bogus"], {}, "/cwd")).toThrow(/unknown option/);
  });
});

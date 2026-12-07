/** Focused behavioral checks for the coordinator/render-dialog rubric fixes. */
import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const SCRIPT = join(ROOT, "packages", "coordinator", "bin", "coordinator")

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
}

const git = (dir: string, args: string[], date?: string) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], {
    env: date ? { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : GIT_ENV,
    encoding: "utf8",
  })

const run = (dir: string, args: string[], script = SCRIPT) =>
  spawnSync(script, args, { cwd: dir, encoding: "utf8", env: GIT_ENV })

const runRender = (args: string[]) =>
  spawnSync("bun", ["--preload", "@opentui/solid/preload", "script/render/render-dialog.tsx", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })

let dir: string

const setup = () => {
  dir = mkdtempSync(join(tmpdir(), "rubric-coordinator-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "true" } }) + "\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"], "2026-11-01T10:00:00+00:00")
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** Claim, commit files in the worktree, and submit; returns the submit result. */
const submitScope = (slug: string, paths: string, files: Record<string, string>) => {
  expect(run(dir, ["claim", slug, "--agent", "t", "--paths", paths]).status).toBe(0)
  const wt = join(dir, "worktree", `wt-${slug}`)
  for (const [rel, content] of Object.entries(files)) {
    const target = join(wt, rel)
    mkdirSync(join(target, ".."), { recursive: true })
    writeFileSync(target, content)
  }
  git(wt, ["add", "-A"])
  git(wt, ["commit", "-q", "-m", "work"], "2026-11-02T10:00:00+00:00")
  return run(wt, ["submit"])
}

describe("rubric: literal vs wildcard scope matching", () => {
  test("a wildcard scope still covers matching files", () => {
    setup()
    const submit = submitScope("wild", "test/coordinator-*.test.ts", {
      "test/coordinator-alpha.test.ts": "covered\n",
    })
    expect(submit.status).toBe(0)
  })

  test("brackets in a literal scope do not match a plain filename", () => {
    setup()
    const submit = submitScope("bracket", "foo[1].ts", { "foo1.ts": "escaped\n" })
    expect(submit.status).toBe(1)
    expect(submit.stderr).toContain("foo1.ts")
  })
})

describe("rubric: doctor reports corrupted state", () => {
  test("a live lease with no recorded worktree path is a failure", () => {
    setup()
    writeFileSync(
      join(dir, ".goal-loop/coordinator/state.json"),
      JSON.stringify({ version: 1, leases: { "empty-wt": { status: "claimed", paths: ".", worktree: "" } }, mergeLock: null }),
    )
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(1)
    const fail = JSON.parse(doc.stdout).checks.find((c: { name: string }) => c.name === "live-lease-worktree")
    expect(fail?.level).toBe("fail")
    expect(fail.message).toContain("no worktree path recorded")
  })

  test("an orphaned merge-lock directory is a failure when no lock is recorded", () => {
    setup()
    mkdirSync(join(dir, ".goal-loop/coordinator/.merge-lock"), { recursive: true })
    writeFileSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"), "slug=orphan pid=1 started=2026-11-01T10:00:00Z\n")
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(1)
    const fail = JSON.parse(doc.stdout).checks.find((c: { name: string }) => c.name === "merge-lock-orphan")
    expect(fail?.level).toBe("fail")
    expect(fail.message).toContain("orphaned merge lock")
  })
})

describe("rubric: render-dialog bench flag and teardown", () => {
  test("--bench=0 is accepted and skips benching", () => {
    const result = runRender(["--bench=0"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("fixed scrollbox configuration")
    expect(result.stdout).not.toContain("bench:")
  }, 30_000)

  test("a negative bench value is rejected", () => {
    const result = runRender(["--bench=-1"])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("non-negative finite")
  }, 30_000)
})

describe("rubric: single stale window", () => {
  test("merge-status follows STALE_SECONDS rather than a hardcoded 3600", () => {
    setup()
    // Run a copy with a one-second window so the age check is observable without waiting an hour.
    const alt = join(dir, "coordinator-short-window")
    const original = readFileSync(SCRIPT, "utf8")
    expect(original).toContain("STALE_SECONDS=3600")
    writeFileSync(alt, original.replace("STALE_SECONDS=3600", "STALE_SECONDS=1"))
    chmodSync(alt, 0o755)

    mkdirSync(join(dir, ".goal-loop/coordinator/.merge-lock"), { recursive: true })
    const started = new Date(Date.now() - 10_000).toISOString().replace(/\.\d{3}Z$/, "Z")
    writeFileSync(join(dir, ".goal-loop/coordinator/.merge-lock/holder"), `slug=holder pid=${process.pid} started=${started}\n`)

    const normal = run(dir, ["merge-status"])
    expect(normal.status).toBe(0)
    expect(JSON.parse(normal.stdout).recommendation).toContain("merge in progress")

    const shortened = run(dir, ["merge-status"], alt)
    expect(shortened.status).toBe(0)
    expect(JSON.parse(shortened.stdout).recommendation).toContain("stale merge lock")
  })
})

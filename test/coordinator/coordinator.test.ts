import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, lstatSync, readlinkSync, symlinkSync, chmodSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")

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

const run = (dir: string, args: string[]) =>
  spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: GIT_ENV })

let dir: string

const setup = (checkScript: string) => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-test-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: checkScript } }) + "\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"], "2026-11-01T10:00:00+00:00")
}

/** A static repo with no manifest at all — the case the old unconditional gate broke. */
const setupNoManifest = () => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-test-"))
  git(dir, ["init", "-q", "-b", "dev"])
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"], "2026-11-01T10:00:00+00:00")
}

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Claim, commit in the wt worktree, submit. Returns the worktree path. */
const claimCommitSubmit = (slug: string, files: Record<string, string>, date: string) => {
  expect(run(dir, ["claim", slug, "--agent", "t", "--paths", "."]).status).toBe(0)
  const wt = join(dir, "worktree", `wt-${slug}`)
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(wt, rel), content)
  git(wt, ["add", "-A"])
  git(wt, ["commit", "-q", "-m", `work for ${slug}`], date)
  expect(run(wt, ["submit"]).status).toBe(0)
  return wt
}

const lease = (slug: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).leases[slug]

const fileOnDev = (path: string) => spawnSync("git", ["-C", dir, "show", `dev:${path}`], { encoding: "utf8" })

describe("coordinator state initialization", () => {
  test("ensure_state never replaces a presence-unknown state file with an empty registry", () => {
    setup("true")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    rmSync(statePath)
    // A self-referential symlink: `[ -f ]`/`[ -e ]` follow it, fail with ELOOP, and read as
    // "no state file yet" — so the first-initialization path mv-installed an empty
    // {"leases":{}} over the entry, orphaning any leases the real target held. Works on any uid.
    symlinkSync(statePath, statePath)
    run(dir, ["status"])
    expect(lstatSync(statePath).isSymbolicLink()).toBe(true)
  })

  test("legacy .term/coordinator state migrates to .goal-loop/coordinator on first run", () => {
    dir = mkdtempSync(join(tmpdir(), "coordinator-test-"))
    git(dir, ["init", "-q", "-b", "dev"])
    mkdirSync(join(dir, ".term/coordinator"), { recursive: true })
    writeFileSync(join(dir, ".term/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
    writeFileSync(join(dir, ".term/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null,"marker":"legacy-state"}\n')
    // An ambient test hook must not disable the migration these cases pin.
    const env: NodeJS.ProcessEnv = { ...GIT_ENV }
    delete env.COORDINATOR_SKIP_TERM_MIGRATION
    const r = spawnSync(SCRIPT, ["status"], { cwd: dir, encoding: "utf8", env })
    expect(r.status).toBe(0)
    expect(r.stderr).toContain("migrated coordinator state from .term/coordinator to .goal-loop/coordinator")
    expect(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).toContain("legacy-state")
    expect(existsSync(join(dir, ".term/coordinator"))).toBe(false)
  })

  test("an existing .goal-loop state wins over a colliding legacy entry; missing entries still move", () => {
    dir = mkdtempSync(join(tmpdir(), "coordinator-test-"))
    git(dir, ["init", "-q", "-b", "dev"])
    mkdirSync(join(dir, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null,"marker":"current-state"}\n')
    mkdirSync(join(dir, ".term/coordinator"), { recursive: true })
    writeFileSync(join(dir, ".term/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null,"marker":"legacy-state"}\n')
    writeFileSync(join(dir, ".term/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
    writeFileSync(join(dir, ".term/coordinator/advancement.jsonl"), "{}\n")
    const env: NodeJS.ProcessEnv = { ...GIT_ENV }
    delete env.COORDINATOR_SKIP_TERM_MIGRATION
    const r = spawnSync(SCRIPT, ["status"], { cwd: dir, encoding: "utf8", env })
    expect(r.status).toBe(0)
    expect(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).toContain("current-state")
    expect(readFileSync(join(dir, ".term/coordinator/state.json"), "utf8")).toContain("legacy-state")
    expect(existsSync(join(dir, ".goal-loop/coordinator/config.json"))).toBe(true)
    expect(existsSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"))).toBe(true)
  })

  test("status and queue on a fresh repo (no state file yet) write no state and take no lock", () => {
    setup("true")
    // setup() pre-creates state.json; a fresh repo has none — that first-init
    // path is where ensure_state used to create state.json + .state.lock, so
    // a routine status/queue poll in a fresh repo wrote coordinator state.
    // Both are pure views (docs/parallel-work.md "Read-only command speed"):
    // a proved-absent state reads as an empty registry instead.
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const lockPath = join(dir, ".goal-loop/coordinator/.state.lock")
    rmSync(statePath)

    const freshStatus = run(dir, ["status", "--json"])
    expect(freshStatus.status, freshStatus.stderr + freshStatus.stdout).toBe(0)
    const parsedStatus = JSON.parse(freshStatus.stdout)
    expect(parsedStatus.summary).toEqual({ submitted: 0, done: 0, active: 0, total: 0 })
    expect(parsedStatus.leases).toEqual({})
    expect(parsedStatus.mergeLock).toBeNull()
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    const freshStatusAll = run(dir, ["status", "--json", "--all"])
    expect(freshStatusAll.status, freshStatusAll.stderr + freshStatusAll.stdout).toBe(0)
    expect(JSON.parse(freshStatusAll.stdout).summary).toEqual({ submitted: 0, done: 0, active: 0, total: 0 })
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    const plainStatus = run(dir, ["status"])
    expect(plainStatus.status, plainStatus.stderr + plainStatus.stdout).toBe(0)
    expect(plainStatus.stdout).toContain("submitted: 0 done: 0")
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    const freshQueue = run(dir, ["queue", "--json"])
    expect(freshQueue.status, freshQueue.stderr + freshQueue.stdout).toBe(0)
    expect(JSON.parse(freshQueue.stdout)).toEqual({ avgMergeSeconds: 120, queue: [] })
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    const plainQueue = run(dir, ["queue"])
    expect(plainQueue.status, plainQueue.stderr + plainQueue.stdout).toBe(0)
    expect(plainQueue.stdout).toContain("(empty)")
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    // A present-but-malformed state file still fails closed and is left untouched.
    writeFileSync(statePath, "not json\n")
    for (const args of [["status", "--json"], ["status"], ["queue", "--json"], ["queue"]] as const) {
      const corrupt = run(dir, [...args])
      expect(corrupt.status, args.join(" ")).not.toBe(0)
      expect(corrupt.stderr).toContain("malformed")
      expect(readFileSync(statePath, "utf8")).toBe("not json\n")
      expect(existsSync(lockPath)).toBe(false)
    }
  })

  test("COORDINATOR_SKIP_TERM_MIGRATION defers the move and reads the legacy dir in place", () => {
    dir = mkdtempSync(join(tmpdir(), "coordinator-test-"))
    git(dir, ["init", "-q", "-b", "dev"])
    mkdirSync(join(dir, ".term/coordinator"), { recursive: true })
    writeFileSync(join(dir, ".term/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
    writeFileSync(join(dir, ".term/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null,"marker":"legacy-state"}\n')
    const r = spawnSync(SCRIPT, ["status"], { cwd: dir, encoding: "utf8", env: { ...GIT_ENV, COORDINATOR_SKIP_TERM_MIGRATION: "1" } })
    expect(r.status).toBe(0)
    expect(readFileSync(join(dir, ".term/coordinator/state.json"), "utf8")).toContain("legacy-state")
    expect(existsSync(join(dir, ".goal-loop/coordinator/state.json"))).toBe(false)
  })
})

describe("presence-unknown coordinator shell paths fail loudly instead of reading as absent", () => {
  // A self-referential symlink: `[ -f ]` follows it, fails with ELOOP, and reads absent —
  // so a gate keyed on `[ -f ... ]` alone silently defaults, skips, or reports empty.
  const loopAt = (path: string) => {
    rmSync(path, { force: true, recursive: true })
    symlinkSync(path, path)
  }

  test("a looped config warns that defaults are in use instead of silently defaulting", () => {
    setup("true")
    loopAt(join(dir, ".goal-loop/coordinator/config.json"))
    const result = run(dir, ["status", "--json"])
    expect(result.status).toBe(0)
    expect(result.stderr).toContain("coordinator config")
    expect(result.stderr).toContain("present but unreadable")
    expect(result.stderr).toContain("using defaults")
    expect(JSON.parse(result.stdout).leases).toEqual({})
  })

  test("a looped advancement ledger is an error, not 'no checklist records yet'", () => {
    setup("true")
    loopAt(join(dir, ".goal-loop/coordinator/advancement.jsonl"))
    const plain = run(dir, ["checklist"])
    expect(plain.status).toBe(1)
    expect(plain.stderr).toContain("advancement ledger")
    expect(plain.stderr).toContain("present but unreadable")
    const json = run(dir, ["checklist", "--json"])
    expect(json.status).toBe(1)
    expect(json.stdout.trim()).not.toBe("[]")
  })

  test("a present-but-unreadable package.json warns on claim instead of skipping the install silently", () => {
    setup("true")
    loopAt(join(dir, "package.json"))
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "loop manifest"], "2026-11-02T10:00:00+00:00")
    const claim = run(dir, ["claim", "loop-inst", "--agent", "t", "--paths", "."])
    expect(claim.status).toBe(0)
    expect(claim.stderr).toContain("install failed in")
  })

  test("doctor fails on a looped spec-check instead of reporting it not found and skipping", () => {
    setup("true")
    const specCheck = join(dir, "script/gate/spec-check.ts")
    mkdirSync(join(specCheck, ".."), { recursive: true })
    symlinkSync(specCheck, specCheck)
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "loop spec-check"], "2026-11-02T10:00:00+00:00")
    const doc = run(dir, ["doctor", "--json"])
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string; level: string }) => c.name === "spec-counts" && c.level === "fail")).toBe(true)
  })
})

describe("worktree dependency bootstrap", () => {
  // A fake lockfile manager on PATH records the directory it was invoked in;
  // the success double creates node_modules there, the failing double never does.
  const fakeNpm = (succeeds: boolean) => {
    setup("true")
    writeFileSync(join(dir, "package-lock.json"), '{"name":"fixture","lockfileVersion":3,"packages":{"":{"name":"fixture"}}}\n')
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "lockfile"], "2026-11-02T10:00:00+00:00")
    const binDir = join(dir, "fake-bin")
    mkdirSync(binDir)
    const record = join(dir, "npm-calls.log")
    const body = succeeds
      ? `printf '%s\\n' "$PWD" >> "${record}"\nmkdir -p node_modules\n`
      : `printf '%s\\n' "$PWD" >> "${record}"\nexit 1\n`
    writeFileSync(join(binDir, "npm"), `#!/bin/sh\n${body}`)
    chmodSync(join(binDir, "npm"), 0o755)
    const env = { ...GIT_ENV, PATH: `${binDir}:${process.env.PATH ?? ""}` }
    return { record, env }
  }

  test("claim autogenerates a missing main node_modules with the lockfile manager and symlinks it into the worktree", () => {
    const { record, env } = fakeNpm(true)
    const claim = spawnSync(SCRIPT, ["claim", "main-bootstrap", "--agent", "t", "--paths", "."], { cwd: dir, encoding: "utf8", env })
    expect(claim.status, claim.stderr).toBe(0)
    expect(existsSync(join(dir, "node_modules"))).toBe(true)
    const worktreeModules = join(dir, "worktree", "wt-main-bootstrap", "node_modules")
    expect(lstatSync(worktreeModules).isSymbolicLink()).toBe(true)
    expect(readlinkSync(worktreeModules)).toBe(join(dir, "node_modules"))
    const calls = readFileSync(record, "utf8").trim().split("\n")
    expect(calls).toEqual([dir])
  })

  test("a failing main install warns, keeps the claim, and falls back to a worktree install", () => {
    const { record, env } = fakeNpm(false)
    const claim = spawnSync(SCRIPT, ["claim", "main-bootstrap-fails", "--agent", "t", "--paths", "."], { cwd: dir, encoding: "utf8", env })
    expect(claim.status, claim.stderr).toBe(0)
    expect(claim.stderr).toContain(`install failed in ${dir}`)
    expect(claim.stderr).toContain("nested worktrees may fail checks that resolve through the main checkout")
    const calls = readFileSync(record, "utf8").trim().split("\n")
    expect(calls[0]).toBe(dir)
    expect(calls[calls.length - 1]).toBe(join(dir, "worktree", "wt-main-bootstrap-fails"))
  })

  test("doctor warns main-node-modules-missing for a lockfile-bearing bare main checkout", () => {
    fakeNpm(true)
    rmSync(join(dir, "fake-bin"), { recursive: true, force: true })
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status, doc.stdout).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    const check = parsed.checks.find((c: { name: string }) => c.name === "main-node-modules-missing")
    expect(check?.level).toBe("warn")
  })
})

describe("malformed coordinator JSON fails closed instead of reading as empty", () => {
  // Every jq fallback in the shell coordinator reads a parse failure as empty,
  // default, or "clear": corrupt state reported zero leases and a free merge
  // lock at exit 0, and claim created a worktree it then could not record.
  const corruptState = (content: string) => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    setup("true")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    writeFileSync(statePath, content)
    return statePath
  }

  test("malformed state is an error on every entry point, never an empty/clear report", () => {
    const statePath = corruptState("{ not json")
    for (const args of [
      ["status"],
      ["status", "--json"],
      ["merge-status"],
      ["queue"],
      ["recover"],
      ["doctor", "--json"],
      ["peers", "--json"],
    ]) {
      const result = run(dir, args)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("state.json")
      expect(result.stderr).toContain("malformed")
      expect(result.stdout).not.toContain("submitted: 0 done: 0")
      expect(result.stdout).not.toContain('"ok":true')
      expect(result.stdout).not.toContain("clear — no merge in progress")
      expect(result.stdout.trim()).not.toBe("[]")
    }
    // The corrupt bytes are left exactly as found for inspection, never replaced.
    expect(readFileSync(statePath, "utf8")).toBe("{ not json")
  })

  test("state that parses but is not a registry object is malformed too", () => {
    for (const content of ["[]\n", '{"leases":[]}\n', '{"version":1}\n', ""]) {
      const statePath = corruptState(content)
      const result = run(dir, ["status", "--json"])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("malformed")
      expect(readFileSync(statePath, "utf8")).toBe(content)
    }
  })

  test("claim refuses malformed state before creating any worktree", () => {
    const statePath = corruptState("{ not json")
    const result = run(dir, ["claim", "no-orphan", "--agent", "t", "--paths", "."])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("malformed")
    expect(result.stdout).not.toContain("clear — no merge in progress")
    expect(existsSync(join(dir, "worktree", "wt-no-orphan"))).toBe(false)
    expect(readFileSync(statePath, "utf8")).toBe("{ not json")
  })

  test("a malformed config warns that defaults are in use instead of silently defaulting", () => {
    for (const content of ["{ not json", "[]\n"]) {
      if (dir) rmSync(dir, { recursive: true, force: true })
      setup("true")
      writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), content)
      const result = run(dir, ["status", "--json"])
      expect(result.status).toBe(0)
      expect(result.stderr).toContain("config.json")
      expect(result.stderr).toContain("malformed")
      expect(result.stderr).toContain("using defaults")
      expect(JSON.parse(result.stdout).leases).toEqual({})
      // The corrupt bytes are left exactly as found.
      expect(readFileSync(join(dir, ".goal-loop/coordinator/config.json"), "utf8")).toBe(content)
    }
  })

  test("a config with wrong-shaped fields warns and falls back to defaults for those fields only", () => {
    setup("true")
    // jq -r previously rendered devBranch: 42 as the branch "42" and an object checkCommand as
    // executable text, with no trace; the valid worktreeDir sibling must not be named or dropped.
    writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), JSON.stringify({ devBranch: 42, worktreeDir: "wt-fields", checkCommand: { x: 1 } }))
    const result = run(dir, ["status", "--json"])
    expect(result.status).toBe(0)
    expect(result.stderr).toContain("config.json has invalid shape: devBranch, checkCommand must be a string")
    expect(JSON.parse(result.stdout).leases).toEqual({})
    expect(readFileSync(join(dir, ".goal-loop/coordinator/config.json"), "utf8")).toContain('"devBranch":42')
  })

  test("a malformed advancement ledger is an error, not 'no records yet'", () => {
    setup("true")
    writeFileSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"), "{ not json\n")
    const plain = run(dir, ["checklist"])
    expect(plain.status).toBe(1)
    expect(plain.stderr).toContain("advancement ledger")
    expect(plain.stderr).toContain("malformed")
    const json = run(dir, ["checklist", "--json"])
    expect(json.status).toBe(1)
    expect(json.stdout.trim()).not.toBe("[]")
  })

  test("an empty advancement ledger is still an empty history, not malformed", () => {
    setup("true")
    writeFileSync(join(dir, ".goal-loop/coordinator/advancement.jsonl"), "")
    const result = run(dir, ["checklist", "--json"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual([])
  })
})

describe("git status failure is unknown, never clean", () => {
  // Looping the worktree git index: rev-parse still succeeds, git status fails (ELOOP).
  const loopGitIndex = (wt: string) => {
    const gitDir = execFileSync("git", ["-C", wt, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim()
    const index = join(gitDir, "index")
    rmSync(index)
    symlinkSync(index, index)
  }

  test("status --json reports uncommitted null when git status fails", () => {
    setup("true")
    expect(run(dir, ["claim", "blind-status", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-blind-status")
    writeFileSync(join(wt, "loose.txt"), "loose\n")
    loopGitIndex(wt)
    const result = run(dir, ["status", "--json"])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout).leases["blind-status"].uncommitted).toBe(null)
  })

  test("release refuses an uninspectable worktree without --force and leaves it in place with it", () => {
    setup("true")
    expect(run(dir, ["claim", "blind-release", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-blind-release")
    writeFileSync(join(wt, "half-done.ts"), "export const half = 1\n")
    loopGitIndex(wt)
    const refused = run(dir, ["release", "blind-release"])
    expect(refused.status).toBe(1)
    expect(lease("blind-release").status).toBe("claimed")
    expect(existsSync(wt)).toBe(true)

    const forced = run(dir, ["release", "blind-release", "--force"])
    expect(forced.status).toBe(0)
    expect(forced.stderr).toContain("could not inspect")
    expect(lease("blind-release").status).toBe("done")
    // Removal is refused while status is blind, never forced blind: the bytes survive.
    expect(readFileSync(join(wt, "half-done.ts"), "utf8")).toBe("export const half = 1\n")
  })

  test("doctor warns instead of staying silent when a live lease's dirtiness is unknown", () => {
    setup("true")
    expect(run(dir, ["claim", "blind-doctor", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-blind-doctor")
    writeFileSync(join(wt, "loose.txt"), "loose\n")
    loopGitIndex(wt)
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string; level: string; message: string }) =>
      c.name === "live-lease-dirty" && c.level === "warn" && c.message.includes("unknown"))).toBe(true)
  })

  test("doctor surfaces preserved uncommitted-work refs without failing or deleting them", () => {
    setup("true")
    // A worktree removal pins leftover bytes under refs/coordinator/saved/<slug>-<epoch>; nothing
    // reads them back, so doctor is the only place that keeps them discoverable later.
    writeFileSync(join(dir, "loose.txt"), "loose\n")
    git(dir, ["add", "loose.txt"])
    git(dir, ["commit", "-q", "-m", "loose"], "2026-11-02T10:00:00+00:00")
    const sha = git(dir, ["rev-parse", "HEAD"]).trim()
    const saved = "refs/coordinator/saved/keep-me-1700000000"
    git(dir, ["update-ref", saved, sha])

    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string; level: string; message: string }) =>
      c.name === "preserved-work" && c.level === "warn" && c.message.includes(saved))).toBe(true)
    // Never deleted: the ref is the only copy of that work.
    expect(git(dir, ["rev-parse", saved]).trim()).toBe(sha)
  })
})

describe("claim requires a registered linked worktree", () => {
  test("a pre-existing plain directory is refused before branch or lease creation", () => {
    setup("true")
    const wt = join(dir, "worktree", "wt-plain-directory")
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(wt, "keep.txt"), "keep\n")

    const claimResult = run(dir, ["claim", "plain-directory", "--agent", "t", "--paths", "."])

    expect(claimResult.status).toBe(1)
    expect(claimResult.stderr).toContain("registered linked worktree")
    expect(lease("plain-directory")).toBeUndefined()
    expect(git(dir, ["branch", "--list", "wt/plain-directory"])).toBe("")
    expect(readFileSync(join(wt, "keep.txt"), "utf8")).toBe("keep\n")
  })

  test("an independent repository at the path is refused", () => {
    setup("true")
    const wt = join(dir, "worktree", "wt-independent-repo")
    mkdirSync(wt, { recursive: true })
    git(wt, ["init", "-q", "-b", "wt/independent-repo"])

    const claimResult = run(dir, ["claim", "independent-repo", "--agent", "t", "--paths", "."])

    expect(claimResult.status).toBe(1)
    expect(claimResult.stderr).toContain("registered linked worktree")
    expect(lease("independent-repo")).toBeUndefined()
    expect(git(dir, ["branch", "--list", "wt/independent-repo"])).toBe("")
  })
})

describe("worktree path present but not a directory is unknown, never absent", () => {
  // Replace the worktree path with a regular file: present, but not a directory.
  // (A symlink component is refused earlier by contained_worktree_rel; a regular
  // file passes containment and reaches the `[ -d ]` decision gates.)
  const fileWorktreePath = (wt: string) => {
    rmSync(wt, { recursive: true, force: true })
    writeFileSync(wt, "not a directory\n")
  }

  test("release blocks on an uninspectable worktree path and forced release leaves it in place", () => {
    setup("true")
    expect(run(dir, ["claim", "loop-release", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-loop-release")
    writeFileSync(join(wt, "half-done.ts"), "export const half = 1\n")
    fileWorktreePath(wt)
    const refused = run(dir, ["release", "loop-release"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("unknown")
    expect(lease("loop-release").status).toBe("claimed")

    const forced = run(dir, ["release", "loop-release", "--force"])
    expect(forced.status).toBe(0)
    expect(forced.stderr).toContain("present but not a directory")
    expect(forced.stderr).toContain("could not remove worktree")
    expect(lease("loop-release").status).toBe("done")
    // Removal refuses a present-but-not-directory path instead of silently returning
    // success: the path itself is left untouched.
    expect(readFileSync(wt, "utf8")).toBe("not a directory\n")
  })

  test("doctor fails distinctly on a live lease whose worktree path is present but not a directory", () => {
    setup("true")
    expect(run(dir, ["claim", "file-doctor", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-file-doctor")
    fileWorktreePath(wt)
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string; level: string; message: string }) =>
      c.name === "live-lease-worktree" && c.level === "fail" && c.message.includes("present but not a directory"))).toBe(true)
  })

  test("doctor fails on an orphaned merge-lock path that is present but not a directory", () => {
    setup("true")
    const lockDir = join(dir, ".goal-loop", "coordinator", ".merge-lock")
    rmSync(lockDir, { recursive: true, force: true })
    symlinkSync(lockDir, lockDir)
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string; level: string }) => c.name === "merge-lock-orphan" && c.level === "fail")).toBe(true)
  })

  test("doctor warns instead of failing on a live merge-lock holder with no recorded mergeLock", () => {
    setup("true")
    // The trial-merge window: merge-next has stashed the live state (which
    // carries mergeLock) and restored the committed copy, so doctor reads no
    // recorded slug while the holder pid is a merge that is still running.
    const lockDir = join(dir, ".goal-loop", "coordinator", ".merge-lock")
    mkdirSync(lockDir, { recursive: true })
    const started = new Date().toISOString().replace(/\.\d+Z$/, "Z")
    writeFileSync(join(lockDir, "holder"), `slug=live-merge branch=wt/live-merge pid=${process.pid} started=${started}\n`)
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    const active = parsed.checks.find((c: { name: string }) => c.name === "merge-lock-active")
    expect(active?.level).toBe("warn")
    expect(active?.message).toContain("lock held by live-merge")
    expect(parsed.checks.some((c: { name: string }) => c.name === "merge-lock-orphan")).toBe(false)
  })

  test("doctor still fails on a merge-lock holder whose pid is dead", () => {
    setup("true")
    const lockDir = join(dir, ".goal-loop", "coordinator", ".merge-lock")
    mkdirSync(lockDir, { recursive: true })
    const dead = spawnSync("bun", ["-e", "process.exit(0)"])
    expect(dead.pid).toBeGreaterThan(0)
    const started = new Date().toISOString().replace(/\.\d+Z$/, "Z")
    writeFileSync(join(lockDir, "holder"), `slug=dead-merge branch=wt/dead-merge pid=${dead.pid} started=${started}\n`)
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    const orphan = parsed.checks.find((c: { name: string }) => c.name === "merge-lock-orphan")
    expect(orphan?.level).toBe("fail")
    expect(orphan?.message).toContain("slug=dead-merge")
  })
})

describe("coordinator merge-next", () => {
  test("a repo with no package.json claims and merges with the gate skipped", () => {
    setupNoManifest()
    const claim = run(dir, ["claim", "no-manifest", "--agent", "t", "--paths", "."])
    expect(claim.status).toBe(0)
    expect(claim.stderr).not.toContain("bun install failed")
    const wt = join(dir, "worktree", "wt-no-manifest")
    writeFileSync(join(wt, "README.md"), "plain prompt library\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work for no-manifest"], "2026-11-02T10:00:00+00:00")
    expect(run(wt, ["submit"]).status).toBe(0)
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merged into dev")
    expect(result.stdout).toContain("gate skipped")
    expect(fileOnDev("README.md").stdout.trim()).toBe("plain prompt library")
    expect(lease("no-manifest").status).toBe("done")
  })

  test("COORDINATOR_CHECK_CMD overrides discovery when the repo has no check script", () => {
    setupNoManifest()
    const wt = claimCommitSubmit("env-gate", { FILE: "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = spawnSync(SCRIPT, ["merge-next"], {
      cwd: wt,
      encoding: "utf8",
      env: { ...GIT_ENV, COORDINATOR_CHECK_CMD: "test -f NEVER" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merged result fails the check")
    expect(lease("env-gate").status).toBe("submitted")
  })

  test("CHECK_COMMAND alias overrides discovery when the repo has no check script", () => {
    setupNoManifest()
    const wt = claimCommitSubmit("alias-gate", { FILE: "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = spawnSync(SCRIPT, ["merge-next"], {
      cwd: wt,
      encoding: "utf8",
      env: { ...GIT_ENV, CHECK_COMMAND: "test -f NEVER" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merged result fails the check")
    expect(lease("alias-gate").status).toBe("submitted")
  })

  test("COORDINATOR_CHECK_CMD wins over the CHECK_COMMAND alias", () => {
    setupNoManifest()
    const wt = claimCommitSubmit("alias-precedence", { FILE: "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = spawnSync(SCRIPT, ["merge-next"], {
      cwd: wt,
      encoding: "utf8",
      env: { ...GIT_ENV, COORDINATOR_CHECK_CMD: "true", CHECK_COMMAND: "test -f NEVER" },
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merged into dev")
    expect(lease("alias-precedence").status).toBe("done")
  })

  test("config checkCommand gates a repo that has no check script", () => {
    setupNoManifest()
    writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree","checkCommand":"test -f NEVER"}\n')
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "configure gate"], "2026-11-01T10:05:00+00:00")
    const wt = claimCommitSubmit("config-gate", { FILE: "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merged result fails the check")
    expect(lease("config-gate").status).toBe("submitted")
  })

  test("a branch whose merge fixes the gate is merged (gate runs on the merged result)", () => {
    // dev's `check` fails pre-merge (FIXED absent) and passes post-merge (wt branch adds it).
    setup("test -f FIXED")
    const wt = claimCommitSubmit("fix-gate", { FIXED: "yes\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merged into dev")
    expect(git(dir, ["rev-parse", "dev"]).trim()).not.toBe(devBefore)
    expect(fileOnDev("FIXED").stdout.trim()).toBe("yes")
    expect(lease("fix-gate").status).toBe("done")
  })

  test("a merged result that fails the check aborts; dev and the lease are untouched", () => {
    setup("test -f FIXED")
    const wt = claimCommitSubmit("no-fix", { OTHER: "x\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merged result fails the check")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(fileOnDev("OTHER").status).not.toBe(0)
    expect(lease("no-fix").status).toBe("submitted")
  })

  test("a merged result that fails the check reports the gate's own output", () => {
    // The gate used to run with its output discarded, so this abort carried no
    // diagnosis at all; the captured tail must reach stderr on failure.
    setup(`sh -c 'echo gate-out-line; echo gate-err-line >&2; exit 1'`)
    const wt = claimCommitSubmit("gate-output", { OTHER: "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("merged result fails the check")
    expect(result.stderr).toContain("check output (last 60 lines):")
    expect(result.stderr).toContain("gate-out-line")
    expect(result.stderr).toContain("gate-err-line")
    expect(lease("gate-output").status).toBe("submitted")
  })

  test("a green gate keeps its output out of the merge transcript", () => {
    setup(`sh -c 'echo gate-noisy-line; exit 0'`)
    const wt = claimCommitSubmit("gate-quiet", { FILE: "q\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merged into dev")
    expect(result.stdout).not.toContain("gate-noisy-line")
    expect(result.stderr).not.toContain("gate-noisy-line")
  })

  test("a normal green merge still lands and the lease is marked done", () => {
    setup("true")
    const wt = claimCommitSubmit("good", { FILE: "y\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(fileOnDev("FILE").stdout.trim()).toBe("y")
    expect(lease("good").status).toBe("done")
  })

  test("the main worktree must be clean before merging", () => {
    setup("true")
    const wt = claimCommitSubmit("dirty", { FILE: "y\n" }, "2026-11-02T10:00:00+00:00")
    writeFileSync(join(dir, "package.json"), '{"name":"dirty","scripts":{"check":"true"}}\n')
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("uncommitted changes")
    // The refusal names the offending tracked files and gives an exact stash-just-those-files
    // recovery (copy-paste), so a landing is not blocked on hand-deriving the stash command.
    expect(result.stderr).toContain("offending files")
    expect(result.stderr).toContain("package.json")
    expect(result.stderr).toContain('stash push -m "before coordinator merge" --')
    expect(result.stderr).toContain("package.json")
    expect(result.stderr).toContain("stash pop")
    // Only tracked changes block the merge, so the advice must not sweep untracked scaffold
    // (packages/, .agents/, the coordinator install itself) into the stash with -u.
    expect(result.stderr).not.toContain("stash push -u")
    expect(fileOnDev("FILE").status).not.toBe(0)
  })

  test("a fast-forward failure leaves dev untouched, keeps the verified scratch branch, and prints the recovery command", () => {
    // The verify-then-fast-forward split is explicit: when the fast-forward cannot happen,
    // the merged result stays on merge-check-* and dev never moves. Simulated deterministically
    // with the documented COORDINATOR_TEST_FF_FAIL hook (the old "check dirties a file" scenario
    // cannot strand the main checkout anymore — the gate runs in a dedicated merge worktree).
    setup("true")
    const wt = claimCommitSubmit("stuck", { FILE: "from-wt\n" }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = spawnSync(SCRIPT, ["merge-next"], {
      cwd: wt,
      encoding: "utf8",
      env: { ...GIT_ENV, COORDINATOR_TEST_FF_FAIL: "1" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("cannot fast-forward dev")
    expect(result.stderr).toContain("recovery:")
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    // HEAD never left dev (merge work happens in a dedicated worktree now).
    expect(git(dir, ["branch", "--show-current"]).trim()).toBe("dev")
    // The verified-green merged result is kept on the scratch branch for manual recovery.
    expect(git(dir, ["branch", "--list", "--format=%(refname:short)", "merge-check-stuck-*"]).trim()).toMatch(/^merge-check-stuck-/)
    expect(lease("stuck").status).toBe("submitted")
    // finishing by hand works: fast-forward dev, then merge-done records the lease
    const scratch = git(dir, ["branch", "--format=%(refname:short)", "--list", "merge-check-stuck-*"]).trim()
    git(dir, ["merge", "--ff-only", scratch])
    const done = run(dir, ["merge-done", "stuck"])
    expect(done.status).toBe(0)
    expect(lease("stuck").status).toBe("done")
    expect(fileOnDev("FILE").stdout.trim()).toBe("from-wt")
  })

  test("the merge-check prune keeps fresh scratch branches and drops stale ones", () => {
    setup("true")
    // Stale scratch: tip commit is the 2026-11-01 initial commit, far older than 60 minutes.
    git(dir, ["branch", "merge-check-stale-1", "dev"])
    // Fresh scratch: tip commit dated now.
    git(dir, ["checkout", "-q", "-b", "merge-check-fresh-1"])
    writeFileSync(join(dir, "fresh.txt"), "x\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "fresh scratch"])
    git(dir, ["checkout", "-q", "dev"])

    const wtGreen = claimCommitSubmit("green", { FILE: "y\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wtGreen, ["merge-next"])
    expect(result.status).toBe(0)
    const remaining = git(dir, ["branch", "--format=%(refname:short)", "--list", "merge-check-*"]).trim()
    expect(remaining).toContain("merge-check-fresh-1")
    expect(remaining).not.toContain("merge-check-stale-1")
  })

  test("the merge-check prune removes a stale scratch worktree before deleting its branch", () => {
    setup("true")
    // An interrupted landing leaves the scratch branch checked out in its merge worktree.
    // `git branch -D` refuses such a branch, so pruning the branch alone leaked both.
    git(dir, ["branch", "merge-check-stale-1", "dev"])
    const staleWt = join(dir, "worktree", "wt-merge-check-stale-1")
    git(dir, ["worktree", "add", "-q", staleWt, "merge-check-stale-1"])
    writeFileSync(join(staleWt, "scratch-note.txt"), "uncommitted scratch work\n")

    const wtGreen = claimCommitSubmit("green", { FILE: "y\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wtGreen, ["merge-next"])
    expect(result.status, result.stderr).toBe(0)
    expect(git(dir, ["branch", "--format=%(refname:short)", "--list", "merge-check-stale-1"]).trim()).toBe("")
    expect(existsSync(staleWt)).toBe(false)
    // The worktree's uncommitted file is saved as a ref, never destroyed.
    const saved = git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim().split("\n").filter(Boolean)
    expect(saved.some((ref) => ref.includes("merge-check-stale-1"))).toBe(true)
  })

  test("the merge-check prune saves real dirt beside ignored runner state", () => {
    setup("true")
    writeFileSync(join(dir, ".gitignore"), ".docs-watch-state.json\n*.log\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "ignore runner state"], "2026-11-01T10:05:00+00:00")
    git(dir, ["branch", "merge-check-stale-1", "dev"])
    const staleWt = join(dir, "worktree", "wt-merge-check-stale-1")
    git(dir, ["worktree", "add", "-q", staleWt, "merge-check-stale-1"])
    // docs-watch leaves gitignored runner state in the scratch worktree. `stash push -u`
    // refuses on it even when an exclude pathspec covers it, so the prune used to keep
    // both the worktree and its branch on every run.
    writeFileSync(join(staleWt, ".docs-watch-state.json"), "{}\n")
    writeFileSync(join(staleWt, ".docs-watch.log"), "changed docs/changelog.html\n")
    writeFileSync(join(staleWt, "scratch-note.txt"), "uncommitted scratch work\n")

    const wtGreen = claimCommitSubmit("green", { FILE: "y\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wtGreen, ["merge-next"])
    expect(result.status, result.stderr).toBe(0)
    expect(git(dir, ["branch", "--format=%(refname:short)", "--list", "merge-check-stale-1"]).trim()).toBe("")
    expect(existsSync(staleWt)).toBe(false)
    const saved = git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim().split("\n").filter(Boolean)
    const ref = saved.find((r) => r.includes("merge-check-stale-1"))
    expect(ref).toBeTruthy()
    // The real bytes survive; the reproducible runner state does not bury them.
    expect(git(dir, ["show", `${ref}^3:scratch-note.txt`])).toBe("uncommitted scratch work\n")
    expect(spawnSync("git", ["-C", dir, "cat-file", "-e", `${ref}^3:.docs-watch-state.json`], { env: GIT_ENV }).status).not.toBe(0)
  })

  test("a branch recording only .goal-loop/coordinator/state.json merges cleanly through the gate", () => {
    setup("true")
    // The bookkeeping branch carries a fabricated record for a PREVIOUS merge — never the lease
    // being merged now (exactly like the real-world record-leases branch).
    const committed = JSON.parse(git(dir, ["show", "dev:.goal-loop/coordinator/state.json"]))
    committed.leases["old-record"] = { agent: "t", paths: ".", branch: "wt/old-record", worktree: "worktree/wt-old-record", status: "done", mergedInto: "dev" }
    const wtRc = claimCommitSubmit("record-clean", { ".goal-loop/coordinator/state.json": JSON.stringify(committed, null, 2) }, "2026-11-02T10:00:00+00:00")
    const result = run(wtRc, ["merge-next"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("merged into dev")
    // dev gained the bookkeeping entry from the branch...
    expect(fileOnDev(".goal-loop/coordinator/state.json").stdout).toContain("\"old-record\"")
    // ...and the exempt dirt (this lease's submitted record) survived the merge, now flipped to done.
    const after = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    expect(after.leases["record-clean"].status).toBe("done")
    expect(after.leases["record-clean"].mergedInto).toBe("dev")
    expect(after.leases["record-clean"].submittedAt).toBeTruthy()
    // No stash files leak into the coordinator directory.
    expect(readdirSync(join(dir, ".goal-loop", "coordinator")).filter((f: string) => f.startsWith(".state-stash."))).toEqual([])
  })

  test("a merge whose docs-auto rotates the changelog commits the archive write", () => {
    setup("true")
    // The real docs-auto with the modules it imports: merge-next only runs it when the
    // merged tree carries it.
    const repoRoot = join(import.meta.dir, "..", "..")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    mkdirSync(join(dir, "script", "diag"), { recursive: true })
    for (const rel of ["script/gate/docs-auto.ts", "script/gate/docs-watch.ts", "script/diag/spec-anchors.ts"]) {
      copyFileSync(join(repoRoot, rel), join(dir, rel))
    }
    // Over the archival threshold: the merge's docs-auto step moves the oldest notes into
    // specs/archive/changelog-behavior-changes.html, which does not exist yet. The archive
    // write used to stay uncommitted in the merge worktree (committed paths were only the
    // live pages), so the notes vanished from docs/changelog.html and never reached the archive.
    mkdirSync(join(dir, "docs"), { recursive: true })
    const notes = Array.from({ length: 81 }, (_, i) => `<!-- behavior-change: n${String(i).padStart(3, "0")} — body -->`)
    writeFileSync(join(dir, "docs", "changelog.html"), `<!doctype html><html><body>\n${notes.join("\n")}\n</body></html>\n`)
    writeFileSync(
      join(dir, "SPEC.md"),
      "# SPEC\n\n<!-- per-slug-workstreams:start -->\n<!-- per-slug-workstreams:end -->\n",
    )
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "docs rotation fixture"], "2026-11-01T10:05:00+00:00")
    const wt = claimCommitSubmit("docs-rotate", { FILE: "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(0)
    expect(fileOnDev("specs/archive/changelog-behavior-changes.html").stdout).toContain("behavior-change: n000 ")
    expect(fileOnDev("docs/changelog.html").stdout).not.toContain("behavior-change: n000 ")
    // Nothing was stranded as preserved scratch work either.
    expect(git(dir, ["for-each-ref", "refs/coordinator/saved"]).trim()).toBe("")
  })

  test("merge-next auto-commits the state.json bookkeeping on dev", () => {
    setup("true")
    const wtBk = claimCommitSubmit("bookkeep", { FILE: "y\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(wtBk, ["merge-next"])
    expect(result.status).toBe(0)
    // The lease-flip commit lands on dev itself; the main worktree carries no state.json dirt anymore.
    const log = git(dir, ["log", "--oneline", "-3", "dev"])
    expect(log).toContain("chore(coordinator): record bookkeep lease done after merge")
    expect(fileOnDev(".goal-loop/coordinator/state.json").stdout).toContain('"bookkeep"')
    expect(fileOnDev(".goal-loop/coordinator/state.json").stdout).toContain('"done"')
    const status = spawnSync("git", ["-C", dir, "status", "--porcelain", "--", ".goal-loop/coordinator/state.json"], { encoding: "utf8", env: GIT_ENV }).stdout
    expect(status).toBe("")
  })

  test("a failing merged result restores the exempt state.json dirt and keeps the lease submitted", () => {
    setup("false")
    const committed = JSON.parse(git(dir, ["show", "dev:.goal-loop/coordinator/state.json"]))
    committed.leases["old-record"] = { agent: "t", paths: ".", branch: "wt/old-record", worktree: "worktree/wt-old-record", status: "done", mergedInto: "dev" }
    const wtRf = claimCommitSubmit("record-fail", { ".goal-loop/coordinator/state.json": JSON.stringify(committed, null, 2) }, "2026-11-02T10:00:00+00:00")
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wtRf, ["merge-next"])
    expect(result.status).toBe(1)
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    const after = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    expect(after.leases["record-fail"].status).toBe("submitted")
    expect(after.leases["record-fail"].submittedAt).toBeTruthy()
    expect(fileOnDev(".goal-loop/coordinator/state.json").stdout).not.toContain("\"old-record\"")
    expect(readdirSync(join(dir, ".goal-loop", "coordinator")).filter((f: string) => f.startsWith(".state-stash."))).toEqual([])
    // and no scratch branches survive the failed gate.
    expect(git(dir, ["branch", "--list", "merge-check-*"]).trim()).toBe("")
  })

  test("a failed gate run leaves no scratch branches behind", () => {
    setup("test -f FIXED")
    const wtNf2 = claimCommitSubmit("no-fix-2", { OTHER: "x\n" }, "2026-11-02T10:00:00+00:00")
    run(wtNf2, ["merge-next"])
    const branches = git(dir, ["branch", "--list", "merge-check-*"]).trim()
    expect(branches).toBe("")
    expect(git(dir, ["branch", "--show-current"]).trim()).toBe("dev")
  })
})

describe("coordinator scope parsing and scratch selection", () => {
  test("claim canonicalizes whitespace-separated --paths to comma-joined", () => {
    setup("true")
    expect(run(dir, ["claim", "canon", "--agent", "t", "--paths", "src/**   test/**"]).status).toBe(0)
    expect(lease("canon").paths).toBe("src/**,test/**")
  })

  test("claim normalizes ./ prefixes, . segments, duplicate and trailing slashes", () => {
    setup("true")
    expect(run(dir, ["claim", "norm", "--agent", "t", "--paths", "./src//x/.,.//docs/"]).status).toBe(0)
    expect(lease("norm").paths).toBe("src/x,docs")
  })

  test("a ./ prefixed scope still overlaps the plain scope", () => {
    setup("true")
    expect(run(dir, ["claim", "plain", "--agent", "t", "--paths", "docs"]).status).toBe(0)
    const blocked = run(dir, ["claim", "dotted", "--agent", "t", "--paths", "./docs/x"])
    expect(blocked.status).toBe(1)
    expect(blocked.stderr).toContain("path overlap with plain")
  })

  test("a ** scope overlaps a file under it, whichever side claimed first", () => {
    setup("true")
    expect(run(dir, ["claim", "glob-owner", "--agent", "t", "--paths", "src/**"]).status).toBe(0)
    const blocked = run(dir, ["claim", "under-glob", "--agent", "t", "--paths", "src/core/x.ts"])
    expect(blocked.status).toBe(1)
    expect(blocked.stderr).toContain("path overlap with glob-owner")
    expect(lease("under-glob")).toBeUndefined()
    expect(run(dir, ["release", "glob-owner"]).status).toBe(0)
    expect(run(dir, ["claim", "file-owner", "--agent", "t", "--paths", "src/core/x.ts"]).status).toBe(0)
    const blockedReverse = run(dir, ["claim", "over-file", "--agent", "t", "--paths", "src/**"])
    expect(blockedReverse.status).toBe(1)
    expect(blockedReverse.stderr).toContain("path overlap with file-owner")
  })

  test("a . scope overlaps any other scope", () => {
    setup("true")
    expect(run(dir, ["claim", "dot-owner", "--agent", "t", "--paths", "."]).status).toBe(0)
    const blocked = run(dir, ["claim", "anywhere", "--agent", "t", "--paths", "src"])
    expect(blocked.status).toBe(1)
    expect(blocked.stderr).toContain("path overlap with dot-owner")
  })

  test("a mid-path glob scope overlaps matching files but not disjoint globs", () => {
    setup("true")
    expect(run(dir, ["claim", "glob-tests", "--agent", "t", "--paths", "test/coordinator-*.test.ts"]).status).toBe(0)
    const blocked = run(dir, ["claim", "one-test", "--agent", "t", "--paths", "test/coordinator-foo.test.ts"])
    expect(blocked.status).toBe(1)
    expect(blocked.stderr).toContain("path overlap with glob-tests")
    expect(run(dir, ["claim", "other-glob", "--agent", "t", "--paths", "test/other-*.test.ts"]).status).toBe(0)
  })

  test("claim --force persists the overlap it overrode on the new lease only", () => {
    setup("true")
    expect(run(dir, ["claim", "plain", "--agent", "t", "--paths", "docs"]).status).toBe(0)
    const forced = run(dir, ["claim", "dotted", "--agent", "t", "--paths", "./docs/x", "--force"])
    expect(forced.status).toBe(0)
    expect(forced.stderr).toContain("path overlap with plain (forced)")
    expect(lease("dotted").forcedOverlap).toBe(true)
    expect(lease("dotted").forcedOverlapWith).toEqual(["plain"])
    expect(typeof lease("dotted").forcedOverlapAt).toBe("string")
    expect(lease("plain").forcedOverlap).toBeUndefined()
  })

  test("claim refuses absolute --paths and .. segments instead of storing an unmatchable scope", () => {
    setup("true")
    const absolute = run(dir, ["claim", "abs", "--agent", "t", "--paths", "/tmp/docs"])
    expect(absolute.status).toBe(1)
    expect(absolute.stderr).toContain("repo-relative")
    const parent = run(dir, ["claim", "up", "--agent", "t", "--paths", "docs/../src"])
    expect(parent.status).toBe(1)
    expect(parent.stderr).toContain(".. segment")
    expect(lease("abs")).toBeUndefined()
    expect(lease("up")).toBeUndefined()
  })

  test("submit matches a ./ prefixed claim against the committed path", () => {
    setup("true")
    expect(run(dir, ["claim", "dot-submit", "--agent", "t", "--paths", "./src/x.ts"]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-dot-submit")
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src", "x.ts"), "export const x = 1\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "in scope work"], "2026-11-02T10:00:00+00:00")
    expect(run(wt, ["submit"]).status).toBe(0)
    expect(lease("dot-submit").status).toBe("submitted")
  })

  test("submit enforces whitespace-separated claimed scopes (space-separated paths in state.json)", () => {
    setup("true")
    expect(run(dir, ["claim", "spaced", "--agent", "t", "--paths", "src/** test/**"]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-spaced")
    mkdirSync(join(wt, "src"), { recursive: true })
    mkdirSync(join(wt, "test"), { recursive: true })
    writeFileSync(join(wt, "src", "a.ts"), "export const a = 1\n")
    writeFileSync(join(wt, "test", "b.test.ts"), "export const b = 1\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "in scope work"], "2026-11-02T10:00:00+00:00")
    expect(run(wt, ["submit"]).status).toBe(0)
    expect(lease("spaced").status).toBe("submitted")
  })

  test("submit detects out-of-scope files in a multi-root repo with no dev branch", () => {
    dir = mkdtempSync(join(tmpdir(), "coordinator-multiroot-"))
    git(dir, ["init", "-q", "-b", "main"])
    writeFileSync(join(dir, "root-one.txt"), "one\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "root one"], "2026-11-01T10:00:00+00:00")
    git(dir, ["checkout", "-q", "--orphan", "other"])
    git(dir, ["rm", "-q", "-r", "-f", "."])
    writeFileSync(join(dir, "root-two.txt"), "two\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "root two"], "2026-11-02T10:00:00+00:00")
    git(dir, ["checkout", "-q", "main"])
    git(dir, ["merge", "-q", "--no-edit", "--allow-unrelated-histories", "-m", "merge two roots", "other"])
    mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
    writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "unrelated-history merge fixture"], "2026-11-03T10:00:00+00:00")
    expect(run(dir, ["claim", "multiroot", "--agent", "t", "--paths", "SPEC.md"]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-multiroot")
    writeFileSync(join(wt, "totally-out-of-scope.ts"), "export const x = 1\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "out of scope work"], "2026-11-04T10:00:00+00:00")
    const result = run(wt, ["submit"])
    expect(result.status).toBe(1)
    expect(`${result.stderr}${result.stdout}`).toContain("outside the claimed paths")
  })

  test("merge-done accepts a newer scratch branch, not only the oldest leftover", () => {
    setup("true")
    const wtMulti = claimCommitSubmit("multi", { FILE: "x\n" }, "2026-11-02T10:00:00+00:00")
    expect(run(wtMulti, ["merge-next", "--review"]).status).toBe(0)
    expect(run(wtMulti, ["merge-next", "--review"]).status).toBe(0) // second pass: lease still submitted, a newer scratch is created
    const scratches = git(dir, ["branch", "--list", "merge-check-multi-*", "--sort=-committerdate"])
      .trim().split("\n").map((l) => l.trim()).filter(Boolean)
    expect(scratches.length).toBe(2)
    git(dir, ["merge", "-q", "--ff-only", scratches[0] as string]) // dev fast-forwards onto the NEWEST scratch
    const done = run(dir, ["merge-done", "multi"])
    expect(done.status).toBe(0)
    expect(lease("multi").status).toBe("done")
  })

  test("a missing option value fails fast instead of spinning on an unconsumed flag", () => {
    setup("true")
    const result = run(dir, ["claim", "bad-args", "--agent"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("--agent requires a value")
  })

  test("merge-done refuses to mark a lease done when its branch never landed", () => {
    setup("true")
    claimCommitSubmit("never-landed", { "FILE": "x\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(dir, ["merge-done", "never-landed"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("not contained")
    expect(lease("never-landed").status).toBe("submitted")
  })

  test("a branch that drops scripts.check cannot land with the gate silently skipped", () => {
    setup("true")
    const wt = claimCommitSubmit("drop-check", { "package.json": '{"name":"fixture"}\n' }, "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["merge-next"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("declares no check script")
    expect(lease("drop-check").status).toBe("submitted")
  })
})

describe("coordinator release", () => {
  test("releasing an idle claim unblocks an overlapping claim", () => {
    setup("true")
    expect(run(dir, ["claim", "idle", "--agent", "t", "--paths", "src"]).status).toBe(0)
    const blocked = run(dir, ["claim", "other", "--agent", "t", "--paths", "src"])
    expect(blocked.status).toBe(1)
    expect(blocked.stderr).toContain("path overlap with idle")

    const released = run(dir, ["release", "idle"])
    expect(released.status).toBe(0)
    expect(released.stdout).toContain("released idle")
    const idle = lease("idle")
    expect(idle.status).toBe("done")
    expect(idle.releaseReason).toBe("released")
    expect(idle.releasedAt).toBeTruthy()
    expect(existsSync(join(dir, "worktree", "wt-idle"))).toBe(false)
    expect(git(dir, ["branch", "--list", "wt/idle"]).trim()).toBe("")

    // the same claim that was rejected now succeeds without --force
    expect(run(dir, ["claim", "other", "--agent", "t", "--paths", "src"]).status).toBe(0)
  })

  test("uncommitted work is refused without --force and preserved in a ref with it", () => {
    setup("true")
    expect(run(dir, ["claim", "busy", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-busy")
    writeFileSync(join(wt, "half-done.ts"), "export const half = 1\n")

    const refused = run(dir, ["release", "busy"])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("unsubmitted work")
    expect(lease("busy").status).toBe("claimed")
    expect(existsSync(wt)).toBe(true)

    const forced = run(dir, ["release", "busy", "--force"])
    expect(forced.status).toBe(0)
    expect(lease("busy").status).toBe("done")
    expect(existsSync(wt)).toBe(false)
    const saved = git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim()
    expect(saved).toContain("refs/coordinator/saved/busy-")
    expect(git(dir, ["stash", "list"])).toContain("coordinator: uncommitted work for lease busy")
  })

  test("regenerable docs-watch runner state is not preserved as saved work", () => {
    setup("true")
    writeFileSync(join(dir, ".gitignore"), ".docs-watch-state.json\n*.log\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "ignore runner state"], "2026-11-01T11:00:00+00:00")
    expect(run(dir, ["claim", "artifacts", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-artifacts")
    writeFileSync(join(wt, ".docs-watch-state.json"), "{}\n")
    writeFileSync(join(wt, ".docs-watch.log"), "changed docs/changelog.html\n")

    const released = run(dir, ["release", "artifacts"])
    expect(released.status).toBe(0)
    expect(existsSync(wt)).toBe(false)
    expect(git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim()).toBe("")
  })

  test("a real ignored file is still preserved, without the runner state beside it", () => {
    setup("true")
    writeFileSync(join(dir, ".gitignore"), ".docs-watch-state.json\n*.log\nlocal.env\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "ignore runner state"], "2026-11-01T11:00:00+00:00")
    expect(run(dir, ["claim", "mixed", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-mixed")
    writeFileSync(join(wt, ".docs-watch-state.json"), "{}\n")
    writeFileSync(join(wt, ".docs-watch.log"), "noise\n")
    writeFileSync(join(wt, "local.env"), "SECRET=real\n")

    expect(run(dir, ["release", "mixed"]).status).toBe(0)
    const refs = git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim().split("\n").filter(Boolean)
    expect(refs.length).toBe(1)
    expect(git(dir, ["show", `${refs[0]}^3:local.env`])).toBe("SECRET=real\n")
    const artifact = spawnSync("git", ["-C", dir, "cat-file", "-e", `${refs[0]}^3:.docs-watch-state.json`], { env: GIT_ENV })
    expect(artifact.status).not.toBe(0)
  })

  test("a preservation that saves nothing never pins another checkout's stash", () => {
    setup("true")
    writeFileSync(join(dir, ".gitignore"), ".docs-watch-state.json\n*.log\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "ignore runner state"], "2026-11-01T11:00:00+00:00")
    // refs/stash is shared across worktrees: a no-op push in the lease worktree must not
    // file the main checkout's stash under the lease's saved ref.
    writeFileSync(join(dir, "main-wip.txt"), "main work\n")
    git(dir, ["stash", "push", "-u", "-m", "main work"])
    const mainStash = git(dir, ["rev-parse", "refs/stash"]).trim()
    expect(run(dir, ["claim", "noop", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-noop")
    writeFileSync(join(wt, ".docs-watch.log"), "noise\n")

    expect(run(dir, ["release", "noop"]).status).toBe(0)
    expect(git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim()).toBe("")
    expect(git(dir, ["rev-parse", "refs/stash"]).trim()).toBe(mainStash)
  })

  test("a branch with unique commits is kept and the recovery command printed", () => {
    setup("true")
    expect(run(dir, ["claim", "wip", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-wip")
    writeFileSync(join(wt, "wip.txt"), "wip\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "wip"], "2026-11-02T10:00:00+00:00")

    expect(run(dir, ["release", "wip"]).status).toBe(1)
    const forced = run(dir, ["release", "wip", "--force"])
    expect(forced.status).toBe(0)
    expect(forced.stdout).toContain("kept branch wt/wip")
    expect(forced.stdout).toContain("worktree add")
    expect(git(dir, ["branch", "--list", "wt/wip"]).trim()).toContain("wt/wip")
    expect(existsSync(wt)).toBe(false)
    expect(lease("wip").status).toBe("done")
  })

  test("a submitted lease is refused (merge-next or merge-abort owns it)", () => {
    setup("true")
    claimCommitSubmit("done-work", { FILE: "y\n" }, "2026-11-02T10:00:00+00:00")
    const result = run(dir, ["release", "done-work"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("is submitted")
    expect(lease("done-work").status).toBe("submitted")
  })

  test("releasing again is idempotent, wt/<slug> is accepted, and an unknown slug errors", () => {
    setup("true")
    expect(run(dir, ["claim", "idle-2", "--agent", "t", "--paths", "."]).status).toBe(0)
    expect(run(dir, ["release", "wt/idle-2"]).status).toBe(0)
    const again = run(dir, ["release", "idle-2"])
    expect(again.status).toBe(0)
    expect(again.stdout).toContain("already done")
    expect(run(dir, ["release", "nope"]).status).toBe(1)
  })

  test("a claimed lease whose worktree is missing is still releasable", () => {
    setup("true")
    expect(run(dir, ["claim", "ghost", "--agent", "t", "--paths", "."]).status).toBe(0)
    git(dir, ["worktree", "remove", join(dir, "worktree", "wt-ghost")])
    const result = run(dir, ["release", "ghost"])
    expect(result.status).toBe(0)
    expect(lease("ghost").status).toBe("done")
  })

  test("a released idle claim leaves doctor green", () => {
    setup("true")
    expect(run(dir, ["claim", "idle-3", "--agent", "t", "--paths", "."]).status).toBe(0)
    expect(run(dir, ["doctor"]).status).toBe(0)
    expect(run(dir, ["release", "idle-3"]).status).toBe(0)
    const doc = run(dir, ["doctor"])
    expect(doc.status).toBe(0)
    expect(doc.stdout).not.toContain("done lease idle-3")
  })

  test("a fresh claimed lease gets no stale warning", () => {
    setup("true")
    expect(run(dir, ["claim", "fresh-doctor", "--agent", "t", "--paths", "."]).status).toBe(0)
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string }) => c.name === "stale-claimed-lease")).toBe(false)
    expect(parsed.checks.some((c: { name: string; level: string }) => c.name === "claimed-lease-fresh" && c.level === "ok")).toBe(true)
  })

  test("doctor warns on a claimed lease idle past the TTL and never releases it", () => {
    setup("true")
    expect(run(dir, ["claim", "stale-doctor", "--agent", "t", "--paths", "src/,docs/"]).status).toBe(0)
    const stateFile = join(dir, ".goal-loop", "coordinator", "state.json")
    const state = JSON.parse(readFileSync(stateFile, "utf8"))
    state.leases["stale-doctor"].activityAt = "2020-01-01T00:00:00Z"
    writeFileSync(stateFile, JSON.stringify(state) + "\n")
    const doc = run(dir, ["doctor", "--json", "--quick"])
    // A stale claim is a warning, not a failure: doctor stays green and read-only.
    expect(doc.status).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    const stale = parsed.checks.filter((c: { name: string }) => c.name === "stale-claimed-lease")
    expect(stale).toHaveLength(1)
    expect(stale[0].level).toBe("warn")
    expect(stale[0].message).toContain("coordinator release stale-doctor")
    expect(stale[0].message).toContain("coordinator pickup stale-doctor --agent <you>")
    expect(lease("stale-doctor").status).toBe("claimed")
    expect(lease("stale-doctor").activityAt).toBe("2020-01-01T00:00:00Z")
  })
})

describe("pickup takes over a stale claimed lease with its recorded paths", () => {
  test("reclaims the lease for a new agent without touching worktree bytes", () => {
    setup("true")
    expect(run(dir, ["claim", "stale-pickup", "--agent", "old", "--paths", "src/,docs/"]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-stale-pickup")
    writeFileSync(join(wt, "wip.txt"), "uncommitted\n")
    const picked = run(dir, ["pickup", "stale-pickup", "--agent", "new"])
    expect(picked.status).toBe(0)
    // claim stores the normalized form, so pickup resumes the same scopes the lease recorded
    expect(picked.stdout).toContain("recorded paths: src,docs")
    expect(picked.stdout).toContain("code-hygiene.sh")
    // The resume advice names this repo's resolved check command (setup declares scripts.check
    // and bun is on PATH here), resolved per repo rather than prescribed.
    expect(picked.stdout).toContain("bun run check before submit")
    expect(lease("stale-pickup").agent).toBe("new")
    expect(lease("stale-pickup").paths).toBe("src,docs")
    expect(lease("stale-pickup").status).toBe("claimed")
    // The dead session's uncommitted work is still there to resume.
    expect(readFileSync(join(wt, "wip.txt"), "utf8")).toBe("uncommitted\n")
  })

  test("resume advice stays generic in a repo with no declared check", () => {
    setupNoManifest()
    expect(run(dir, ["claim", "pickup-nocheck", "--agent", "old", "--paths", "."]).status).toBe(0)
    const picked = run(dir, ["pickup", "pickup-nocheck", "--agent", "new"])
    expect(picked.status).toBe(0)
    // No manifest declares no check: the advice must not prescribe `bun run check`.
    expect(picked.stdout).toContain("the repo check command before submit")
    expect(picked.stdout).not.toContain("bun run check before submit")
  })

  test("refuses unknown and done leases", () => {
    setup("true")
    expect(run(dir, ["pickup", "no-such-lease", "--agent", "new"]).status).toBe(1)
    expect(run(dir, ["claim", "done-pickup", "--agent", "old", "--paths", "."]).status).toBe(0)
    expect(run(dir, ["release", "done-pickup"]).status).toBe(0)
    const again = run(dir, ["pickup", "done-pickup", "--agent", "new"])
    expect(again.status).toBe(1)
    expect(again.stderr).toContain("cannot overwrite")
    // The refusal is the only output: no "reclaiming" line for a lease that cannot be reclaimed.
    expect(again.stdout).not.toContain("reclaiming")
  })
})

describe("doctor --json healthy object", () => {
  test("doctor --json emits one machine-readable object in the healthy case", () => {
    setup("true")
    const doc = run(dir, ["doctor", "--json"])
    expect(doc.status).toBe(0)
    // stdout is exactly one JSON value: no human lines mixed in.
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.ok).toBe(true)
    expect(parsed.failures).toBe(0)
    expect(Array.isArray(parsed.checks)).toBe(true)
    expect(parsed.checks.length).toBeGreaterThan(0)
    for (const check of parsed.checks) {
      expect(typeof check.name).toBe("string")
      expect(check.name.length).toBeGreaterThan(0)
      expect(["ok", "warn", "fail"]).toContain(check.level)
      expect(typeof check.message).toBe("string")
      expect(check.message.length).toBeGreaterThan(0)
    }
    expect(parsed.checks.some((c: { level: string }) => c.level === "fail")).toBe(false)
  })

  test("doctor on a fresh repo creates no state and takes no lock", () => {
    dir = mkdtempSync(join(tmpdir(), "coordinator-test-"))
    git(dir, ["init", "-q", "-b", "dev"])
    git(dir, ["commit", "-q", "--allow-empty", "-m", "initial"], "2026-11-01T10:00:00+00:00")
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status, doc.stderr + doc.stdout).toBe(0)
    expect(JSON.parse(doc.stdout).ok).toBe(true)
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false)
    const help = run(dir, ["doctor", "--help"])
    expect(help.status, help.stderr).toBe(0)
    expect(existsSync(join(dir, ".goal-loop"))).toBe(false)
  })

  test("doctor --json reflects a failing check and keeps the non-zero exit", () => {
    setup("true")
    // A live lease whose worktree was removed is a doctor failure ("has no worktree").
    expect(run(dir, ["claim", "ghost-json", "--agent", "t", "--paths", "."]).status).toBe(0)
    git(dir, ["worktree", "remove", join(dir, "worktree", "wt-ghost-json")])
    const doc = run(dir, ["doctor", "--json"])
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.ok).toBe(false)
    expect(parsed.failures).toBeGreaterThan(0)
    const fails = parsed.checks.filter((c: { level: string }) => c.level === "fail")
    expect(fails.length).toBe(parsed.failures)
    expect(fails.some((c: { message: string }) => c.message.includes("has no worktree"))).toBe(true)
    expect(fails.some((c: { name: string }) => c.name === "live-lease-worktree")).toBe(true)
  })

  test("doctor --json keeps tabs and newlines inside a check message", () => {
    setup("true")
    // An orphan merge lock reports its holder verbatim; git/text errors routinely carry both.
    const lockDir = join(dir, ".goal-loop", "coordinator", ".merge-lock")
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(join(lockDir, "holder"), "agent\tquoted\nsecond line")
    const doc = run(dir, ["doctor", "--json", "--quick"])
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    const orphan = parsed.checks.filter((c: { name: string }) => c.name === "merge-lock-orphan")
    expect(orphan).toHaveLength(1)
    expect(orphan[0].level).toBe("fail")
    expect(orphan[0].message).toContain("(holder: agent\tquoted\nsecond line);")
    // TSV framing used to shift columns and emit a second check with null level/message.
    for (const check of parsed.checks) {
      expect(typeof check.name).toBe("string")
      expect(["ok", "warn", "fail"]).toContain(check.level)
      expect(typeof check.message).toBe("string")
    }
  })

  test("doctor still fails on a live lease with a non-canonical worktree path", () => {
    setup("true")
    expect(run(dir, ["claim", "unsafe-live", "--agent", "t", "--paths", "."]).status).toBe(0)
    const stateFile = join(dir, ".goal-loop", "coordinator", "state.json")
    const state = JSON.parse(readFileSync(stateFile, "utf8"))
    state.leases["unsafe-live"].worktree = "worktrees/wt-unsafe-live"
    writeFileSync(stateFile, JSON.stringify(state) + "\n")
    const doc = run(dir, ["doctor", "--json"])
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string }) => c.name === "unsafe-lease-worktree")).toBe(true)
  })

  test("doctor warns but stays green on a done lease with a historical non-canonical path", () => {
    setup("true")
    claimCommitSubmit("stale-done", { d: "y\n" }, "2026-11-02T10:00:00+00:00")
    git(dir, ["worktree", "remove", join(dir, "worktree", "wt-stale-done")])
    const stateFile = join(dir, ".goal-loop", "coordinator", "state.json")
    const state = JSON.parse(readFileSync(stateFile, "utf8"))
    state.leases["stale-done"].status = "done"
    state.leases["stale-done"].worktree = "worktrees/wt-stale-done"
    writeFileSync(stateFile, JSON.stringify(state) + "\n")
    const doc = run(dir, ["doctor", "--json"])
    expect(doc.status).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.ok).toBe(true)
    expect(parsed.checks.some((c: { name: string; level: string }) => c.name === "legacy-lease-path" && c.level === "warn")).toBe(true)
  })

  test("doctor --quick skips the spec-check probe but keeps every structural check", () => {
    setup("true")
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(
      join(dir, "script", "gate", "spec-check.ts"),
      'import { writeFileSync } from "node:fs"\nwriteFileSync("spec-probe-ran", "yes\\n")\n',
    )
    const quick = run(dir, ["doctor", "--json", "--quick"])
    expect(quick.status).toBe(0)
    const parsed = JSON.parse(quick.stdout)
    expect(parsed.ok).toBe(true)
    expect(parsed.checks.some((c: { name: string; level: string }) => c.name === "spec-counts-skipped" && c.level === "warn")).toBe(true)
    expect(parsed.checks.some((c: { name: string }) => c.name === "main-branch")).toBe(true)
    expect(existsSync(join(dir, "spec-probe-ran"))).toBe(false)
    // The default stays thorough: the same probe runs without --quick.
    expect(run(dir, ["doctor", "--json"]).status).toBe(0)
    expect(existsSync(join(dir, "spec-probe-ran"))).toBe(true)
  })

  test("status --json --all batches many done leases without dropping them", () => {
    setup("true")
    const statePath = join(dir, ".goal-loop", "coordinator", "state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    for (let i = 0; i < 60; i++) {
      state.leases[`bulk-${i}`] = {
        agent: "t", paths: ".", branch: `wt/bulk-${i}`, worktree: `worktree/wt-bulk-${i}`,
        status: "done", submittedAt: "2026-11-01T09:00:00+00:00", mergedAt: "2026-11-01T09:01:00+00:00",
      }
    }
    state.leases["live"] = {
      agent: "t", paths: ".", branch: "wt/live", worktree: "worktree/wt-live",
      status: "claimed", createdAt: "2026-11-02T10:00:00+00:00",
    }
    writeFileSync(statePath, `${JSON.stringify(state)}\n`)

    const active = JSON.parse(run(dir, ["status", "--json"]).stdout)
    expect(Object.keys(active.leases)).toEqual(["live"])
    expect(active.summary).toEqual({ submitted: 0, done: 60, active: 1, total: 61 })

    const all = JSON.parse(run(dir, ["status", "--json", "--all"]).stdout)
    expect(Object.keys(all.leases).length).toBe(61)
    expect(all.leases["bulk-0"].status).toBe("done")
    expect(all.leases["bulk-0"].uncommitted).toBe(null)
    expect(all.leases["live"].worktreePath).toBe(join(dir, "worktree", "wt-live"))
    expect(all.summary).toEqual({ submitted: 0, done: 60, active: 1, total: 61 })
  })
})

describe("coordinator help discoverability", () => {
  test("top-level help advertises merge-next --target", () => {
    setup("true")
    const help = run(dir, ["--help"])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain("merge-next [<slug>|--target <slug>] [--review]")
    expect(help.stdout).toContain("--target names a lease from the main repo")
  })

  test("top-level help advertises doctor --json --quick and the spec-check gate", () => {
    setup("true")
    const help = run(dir, ["--help"])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain("doctor [--json] [--quick]")
    expect(help.stdout).toContain("--json emits {ok,failures,checks:[{name,level,message}]}")
    expect(help.stdout).toContain("--quick skips the spec-check probe")
    expect(help.stdout).toContain("spec-check gate")
    expect(help.stdout).not.toContain("SPEC marker")
  })

  test("claim --help is its own usage line, with no merge-status advisory in front", () => {
    setup("true")
    const help = run(dir, ["claim", "--help"])
    expect(help.status).toBe(0)
    expect(help.stdout).not.toContain("merge-status:")
    expect(help.stdout.trim()).toBe(
      "usage: coordinator claim <task> --agent <you> --paths <scope> [--force]\n  widen a claimed lease: coordinator claim <task> [--agent <you>] --add-paths <extra scope> [--force]",
    )
  })

  test("status --help and queue --help print their own usage, not the top-level help", () => {
    setup("true")
    for (const [cmd, usage] of [["status", "usage: coordinator status [--json] [--all]"], ["queue", "usage: coordinator queue [--json]"]] as const) {
      const help = run(dir, [cmd, "--help"])
      expect(help.status).toBe(0)
      expect(help.stdout.trim()).toBe(usage)
      expect(help.stdout).not.toContain("claim <task>")
    }
  })
})

describe("unreadable coordinator state fails closed (coordinator-state-read-unknowns)", () => {
  const poisonState = () => {
    writeFileSync(
      join(dir, ".goal-loop/coordinator/state.json"),
      JSON.stringify({ version: 1, leases: { poison: "junk" }, mergeLock: null }) + "\n",
    )
  }

  test("doctor fails its lease inventory instead of reporting every worktree check ok", () => {
    setup("true")
    poisonState()
    const poisonedDoctor = run(dir, ["doctor", "--json", "--quick"])
    expect(poisonedDoctor.status).toBe(1)
    const parsed = JSON.parse(poisonedDoctor.stdout)
    expect(parsed.ok).toBe(false)
    expect(parsed.checks.some((c: { name: string; level: string }) =>
      c.name === "lease-inventory" && c.level === "fail")).toBe(true)
    expect(parsed.checks.some((c: { message: string }) =>
      c.message.includes("all live leases have their worktree"))).toBe(false)
  })

  test("status refuses instead of printing zero counts over unreadable state", () => {
    setup("true")
    poisonState()
    const poisonedStatus = run(dir, ["status"])
    expect(poisonedStatus.status).toBe(1)
    expect(poisonedStatus.stderr).toContain("could not read lease counts")
    expect(poisonedStatus.stdout).not.toContain("submitted: 0")
  })

  test("status --json refuses instead of printing an empty lease set over unreadable state", () => {
    setup("true")
    poisonState()
    const poisonedStatusJson = run(dir, ["status", "--json"])
    expect(poisonedStatusJson.status).toBe(1)
    expect(poisonedStatusJson.stderr).toContain("could not read leases")
  })

  test("queue refuses instead of printing an empty queue over unreadable state", () => {
    setup("true")
    poisonState()
    const poisonedQueue = run(dir, ["queue"])
    expect(poisonedQueue.status).toBe(1)
    expect(poisonedQueue.stderr).toContain("could not read submitted leases")
    expect(poisonedQueue.stdout).not.toContain("(empty)")
    const poisonedQueueJson = run(dir, ["queue", "--json"])
    expect(poisonedQueueJson.status).toBe(1)
    expect(poisonedQueueJson.stdout).not.toContain('"queue"')
  })
})

describe("unreadable root, time, and inventory reads are unknown, never guessed (coordinator-shell-residual-unknowns)", () => {
  const shimPath = (name: string, body: string) => {
    const shimDir = join(dir, "shim")
    mkdirSync(shimDir, { recursive: true })
    const shimFile = join(shimDir, name)
    writeFileSync(shimFile, body)
    chmodSync(shimFile, 0o755)
    return `${shimDir}:${process.env.PATH ?? ""}`
  }
  const realBin = (n: string) => spawnSync("sh", ["-c", `command -v ${n}`], { encoding: "utf8" }).stdout.trim()
  const runPath = (args: string[], path: string) =>
    spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: { ...GIT_ENV, PATH: path } })

  test("a failed worktree list in a linked worktree refuses instead of treating the link as the state root", () => {
    setup("true")
    const linkWt = join(dir, "link-wt")
    git(dir, ["worktree", "add", "-q", "--detach", linkWt, "HEAD"])
    const shimmedPath = shimPath("git", `#!/bin/sh\ncase "$*" in *"worktree list"*) exit 1;; esac\nexec "${realBin("git")}" "$@"\n`)
    const statusResult = spawnSync(SCRIPT, ["status"], { cwd: linkWt, encoding: "utf8", env: { ...GIT_ENV, PATH: shimmedPath } })
    expect(statusResult.status).toBe(1)
    expect(statusResult.stderr).toContain("could not determine the main worktree")
  })

  test("queue reports waited 0 for an unparseable submittedAt instead of now minus epoch 0", () => {
    setup("true")
    claimCommitSubmit("q-bogus", { "q.txt": "q\n" }, "2026-11-02T10:00:00+00:00")
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const st = JSON.parse(readFileSync(statePath, "utf8"))
    st.leases["q-bogus"].submittedAt = "not-a-date"
    writeFileSync(statePath, JSON.stringify(st) + "\n")
    const queueResult = run(dir, ["queue", "--json"])
    expect(queueResult.status, queueResult.stderr).toBe(0)
    const parsed = JSON.parse(queueResult.stdout)
    expect(parsed.queue).toHaveLength(1)
    expect(parsed.queue[0].waitedSeconds).toBe(0)
  })

  test("doctor warns instead of reporting claimed-lease-fresh when the current time cannot be read", () => {
    setup("true")
    expect(run(dir, ["claim", "now-blind", "--agent", "t", "--paths", "."]).status).toBe(0)
    const shimmedPath = shimPath("date", `#!/bin/sh\ncase "$*" in "-u +%s") exit 1;; esac\nexec "${realBin("date")}" "$@"\n`)
    const doc = runPath(["doctor", "--json", "--quick"], shimmedPath)
    expect(doc.status, doc.stderr).toBe(0)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string; level: string }) => c.name === "claimed-lease-time-unknown" && c.level === "warn")).toBe(true)
    expect(parsed.checks.some((c: { name: string; level: string }) => c.name === "claimed-lease-fresh" && c.level === "ok")).toBe(false)
  })

  test("doctor fails the dangling-symlink check when the worktree list cannot be read", () => {
    setup("true")
    const shimmedPath = shimPath(
      "git",
      `#!/bin/sh\ncase "$*" in *"worktree list"*) if [ "\${1:-}" = "-C" ]; then exit 1; fi;; esac\nexec "${realBin("git")}" "$@"\n`,
    )
    const doc = runPath(["doctor", "--json", "--quick"], shimmedPath)
    expect(doc.status).toBe(1)
    const parsed = JSON.parse(doc.stdout)
    expect(parsed.checks.some((c: { name: string; message: string }) => c.name === "node-modules-symlink" && c.message.includes("could not list worktrees"))).toBe(true)
    expect(parsed.checks.some((c: { name: string }) => c.name === "node-modules-symlinks-clean")).toBe(false)
  })
})

describe("unreadable lease field reads fail closed (coordinator-lease-field-unknowns)", () => {
  const poisonLease = (slug: string) => {
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases[slug] = "junk"
    writeFileSync(statePath, JSON.stringify(state) + "\n")
  }

  test("pickup refuses on an unreadable lease record instead of reporting no lease", () => {
    setup("true")
    expect(run(dir, ["claim", "pickup-poison", "--agent", "old", "--paths", "."]).status).toBe(0)
    poisonLease("pickup-poison")
    const picked = run(dir, ["pickup", "pickup-poison", "--agent", "new"])
    expect(picked.status).toBe(1)
    expect(picked.stderr).toContain("could not read lease pickup-poison")
    expect(picked.stderr).not.toContain("no lease for")
    expect(picked.stdout).not.toContain("reclaiming")
  })

  test("heartbeat refuses on an unreadable lease record instead of reporting no lease", () => {
    setup("true")
    expect(run(dir, ["claim", "hb-poison", "--agent", "t", "--paths", "."]).status).toBe(0)
    poisonLease("hb-poison")
    const beat = run(dir, ["heartbeat", "--slug", "hb-poison", "--note", "alive"])
    expect(beat.status).toBe(1)
    expect(beat.stderr).toContain("could not read lease hb-poison")
    expect(beat.stderr).not.toContain("no lease for")
  })

  test("identify refuses on an unreadable lease record instead of reporting no lease", () => {
    setup("true")
    expect(run(dir, ["claim", "id-poison", "--agent", "t", "--paths", "."]).status).toBe(0)
    poisonLease("id-poison")
    const identified = run(dir, ["identify", "ses_1", "--slug", "id-poison"])
    expect(identified.status).toBe(1)
    expect(identified.stderr).toContain("could not read lease id-poison")
    expect(identified.stderr).not.toContain("no lease for")
  })

  test("identify refuses when a peer record cannot be read for the session clash check", () => {
    setup("true")
    expect(run(dir, ["claim", "clash-target", "--agent", "t", "--paths", "src"]).status).toBe(0)
    expect(run(dir, ["claim", "clash-peer", "--agent", "t", "--paths", "docs"]).status).toBe(0)
    poisonLease("clash-peer")
    const identified = run(dir, ["identify", "ses_dup", "--slug", "clash-target"])
    expect(identified.status).toBe(1)
    expect(identified.stderr).toContain("could not read leases")
    expect(lease("clash-target").session).toBeUndefined()
  })

  test("release refuses on an unreadable lease record and touches nothing", () => {
    setup("true")
    expect(run(dir, ["claim", "rel-poison", "--agent", "t", "--paths", "."]).status).toBe(0)
    poisonLease("rel-poison")
    const released = run(dir, ["release", "rel-poison"])
    expect(released.status).toBe(1)
    expect(released.stderr).toContain("could not read lease rel-poison")
    expect(released.stderr).not.toContain("no lease for")
    expect(existsSync(join(dir, "worktree", "wt-rel-poison"))).toBe(true)
  })

  test("submit refuses on an unreadable lease record instead of reporting no claimed lease", () => {
    setup("true")
    expect(run(dir, ["claim", "sub-poison", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-sub-poison")
    writeFileSync(join(wt, "work.txt"), "w\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work"], "2026-11-02T10:00:00+00:00")
    poisonLease("sub-poison")
    const submitted = run(wt, ["submit"])
    expect(submitted.status).toBe(1)
    expect(submitted.stderr).toContain("could not read lease sub-poison")
    expect(submitted.stderr).not.toContain("no claimed lease")
    expect(lease("sub-poison")).toBe("junk")
  })
})

describe("coordinator land", () => {
  test("land submits, merges with --wait, and prints the lease record", () => {
    setup("true")
    expect(run(dir, ["claim", "land-happy", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-land-happy")
    writeFileSync(join(wt, "FILE"), "z\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work for land-happy"], "2026-11-02T10:00:00+00:00")
    const result = run(wt, ["land", "--wait"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("submitted wt/land-happy")
    expect(result.stdout).toContain("merged into dev")
    expect(fileOnDev("FILE").stdout.trim()).toBe("z")
    expect(lease("land-happy").status).toBe("done")
    const printed = JSON.parse(result.stdout.trim().split("\n").pop() ?? "{}")
    expect(printed.lease.status).toBe("done")
    expect(printed.summary.done).toBe(1)
  })

  test("land retries the merge for an already-submitted lease after a failed gate", () => {
    setup("test -f OK")
    expect(run(dir, ["claim", "land-retry", "--agent", "t", "--paths", "."]).status).toBe(0)
    const wt = join(dir, "worktree", "wt-land-retry")
    writeFileSync(join(wt, "FILE"), "z\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "work for land-retry"], "2026-11-02T10:00:00+00:00")
    // The gate wants OK: the first landing submits, then fails the merge gate and
    // leaves the lease submitted (merge-next keeps it for a retry).
    const first = run(wt, ["land", "--wait"])
    expect(first.status).toBe(1)
    expect(first.stderr).toContain("merged result fails the check")
    expect(lease("land-retry").status).toBe("submitted")
    // Fix the branch; the same one-command chain must resume at the merge instead
    // of dead-ending on submit's "expected claimed" refusal.
    writeFileSync(join(wt, "OK"), "")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "make the gate green"], "2026-11-02T10:05:00+00:00")
    const second = run(wt, ["land", "--wait"])
    expect(second.status).toBe(0)
    expect(second.stderr).toContain("already submitted; retrying the merge")
    expect(lease("land-retry").status).toBe("done")
    expect(fileOnDev("FILE").stdout.trim()).toBe("z")
  })

  test("land from the main checkout refuses without a wt/<slug> branch", () => {
    setup("true")
    const result = run(dir, ["land"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("land requires current branch wt/<slug>")
  })

  test("land --bogus exits 1 naming the unknown flag", () => {
    setup("true")
    const result = run(dir, ["land", "--bogus"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("unknown flag --bogus")
  })

  test("land --help prints usage and exits 0", () => {
    setup("true")
    const result = run(dir, ["land", "--help"])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("usage: coordinator land [--wait] [--force]")
  })
})

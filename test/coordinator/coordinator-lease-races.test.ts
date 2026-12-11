import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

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

const run = (dir: string, args: string[], extraEnv?: Record<string, string>) =>
  spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: { ...GIT_ENV, ...(extraEnv ?? {}) } })

let dir: string
const extraDirs: string[] = []

const setup = (checkScript = "true") => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-races-"))
  extraDirs.push(dir)
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: checkScript } }) + "\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"], "2026-11-01T10:00:00+00:00")
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  for (const extra of extraDirs) rmSync(extra, { recursive: true, force: true })
  extraDirs.length = 0
})

const claimCommitSubmit = (slug: string, files: Record<string, string>, date: string, paths = ".") => {
  expect(run(dir, ["claim", slug, "--agent", "t", "--paths", paths]).status).toBe(0)
  const wt = join(dir, "worktree", `wt-${slug}`)
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(wt, rel), content)
  git(wt, ["add", "-A"])
  git(wt, ["commit", "-q", "-m", `work for ${slug}`], date)
  expect(run(wt, ["submit"]).status).toBe(0)
  return wt
}

const lease = (slug: string) =>
  JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8")).leases[slug]

/** A `git` shim on PATH that fails only invocations matching `pattern` (exit 128), else delegates. */
const failingGitShim = (pattern: string): Record<string, string> => {
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()
  const shimDir = join(dir, "git-shim")
  mkdirSync(shimDir, { recursive: true })
  writeFileSync(join(shimDir, "git"), `#!/bin/sh\ncase "$*" in *"${pattern}"*) exit 128;; esac\nexec "${realGit}" "$@"\n`)
  chmodSync(join(shimDir, "git"), 0o755)
  return { PATH: `${shimDir}:${process.env.PATH ?? ""}` }
}

describe("coordinator lease race fixes", () => {
  test("N parallel claims all survive in state.json (no dropped lease)", async () => {
    setup("true")
    const N = 8
    const procs = Array.from({ length: N }, (_, i) =>
      Bun.spawn([SCRIPT, "claim", `slug-${i}`, "--agent", `a${i}`, "--paths", `p${i}/**`], {
        cwd: dir,
        env: GIT_ENV,
        stdout: "pipe",
        stderr: "pipe",
      }),
    )
    const codes = await Promise.all(procs.map((p) => p.exited))
    for (const c of codes) expect(c).toBe(0)
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    for (let i = 0; i < N; i++) {
      expect(state.leases[`slug-${i}`]).toMatchObject({
        agent: `a${i}`,
        paths: `p${i}/**`,
        branch: `wt/slug-${i}`,
        worktree: `worktree/wt-slug-${i}`,
        status: "claimed",
      })
    }
  })

  test("interleaved claim/submit leaves no writes lost", async () => {
    setup("true")
    for (let i = 0; i < 4; i++) {
      expect(run(dir, ["claim", `a${i}`, "--agent", "t", "--paths", `pa${i}/**`]).status).toBe(0)
    }
    for (let i = 0; i < 4; i++) {
      const wt = join(dir, "worktree", `wt-a${i}`)
      mkdirSync(join(wt, `pa${i}`), { recursive: true })
      writeFileSync(join(wt, `pa${i}`, `f${i}.txt`), "x\n")
      git(wt, ["add", "-A"])
      git(wt, ["commit", "-q", "-m", "c"])
    }
    const ops = [
      ...Array.from({ length: 4 }, (_, i) =>
        Bun.spawn([SCRIPT, "submit"], {
          cwd: join(dir, "worktree", `wt-a${i}`),
          env: GIT_ENV,
          stdout: "pipe",
          stderr: "pipe",
        }),
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        Bun.spawn([SCRIPT, "claim", `b${i}`, "--agent", "t", "--paths", `pb${i}/**`], {
          cwd: dir,
          env: GIT_ENV,
          stdout: "pipe",
          stderr: "pipe",
        }),
      ),
    ]
    const codes = await Promise.all(ops.map((p) => p.exited))
    for (const c of codes) expect(c).toBe(0)
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    for (let i = 0; i < 4; i++) {
      expect(state.leases[`a${i}`]?.status).toBe("submitted")
      expect(state.leases[`b${i}`]?.status).toBe("claimed")
    }
  })

  test("a claim racing a submit never erases the other's write (injected write-path sleep)", async () => {
    setup("true")
    expect(run(dir, ["claim", "s", "--agent", "t", "--paths", "ps/**"]).status).toBe(0)
    const wts = join(dir, "worktree", "wt-s")
    mkdirSync(join(wts, "ps"), { recursive: true })
    writeFileSync(join(wts, "ps", "f.txt"), "x\n")
    git(wts, ["add", "-A"])
    git(wts, ["commit", "-q", "-m", "c"])

    const slow = { ...GIT_ENV, COORDINATOR_TEST_STATE_WRITE_SLEEP: "0.2" }
    const claim = Bun.spawn([SCRIPT, "claim", "c", "--agent", "t", "--paths", "pc/**"], {
      cwd: dir,
      env: slow,
      stdout: "pipe",
      stderr: "pipe",
    })
    const submit = Bun.spawn([SCRIPT, "submit"], { cwd: wts, env: slow, stdout: "pipe", stderr: "pipe" })
    const [c1, c2] = await Promise.all([claim.exited, submit.exited])
    expect(c1).toBe(0)
    expect(c2).toBe(0)
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop/coordinator/state.json"), "utf8"))
    expect(state.leases["c"]?.status).toBe("claimed")
    expect(state.leases["s"]?.status).toBe("submitted")
  })

  test("FIFO refuses a non-head lease; --force lands it, --target names the head", () => {
    setup("true")
    // older submitted lease (FIFO head)
    expect(run(dir, ["claim", "old", "--agent", "t", "--paths", "old.txt"]).status).toBe(0)
    const wtOld = join(dir, "worktree", "wt-old")
    writeFileSync(join(wtOld, "old.txt"), "o\n")
    git(wtOld, ["add", "-A"])
    git(wtOld, ["commit", "-q", "-m", "old"], "2026-11-02T10:00:00+00:00")
    expect(run(wtOld, ["submit"]).status).toBe(0)
    // newer submitted lease (non-head)
    expect(run(dir, ["claim", "new", "--agent", "t", "--paths", "new.txt"]).status).toBe(0)
    const wtNew = join(dir, "worktree", "wt-new")
    writeFileSync(join(wtNew, "new.txt"), "n\n")
    git(wtNew, ["add", "-A"])
    git(wtNew, ["commit", "-q", "-m", "new"], "2026-11-02T10:01:00+00:00")
    expect(run(wtNew, ["submit"]).status).toBe(0)

    // FIFO guard: the caller's newer lease is not head, so it is refused with a queue hint
    const refused = run(wtNew, ["merge-next"])
    expect(refused.status).toBe(1)
    expect(`${refused.stderr}${refused.stdout}`).toContain("not the FIFO head")
    expect(lease("new").status).toBe("submitted")
    // --force overrides FIFO and lands the caller's lease
    const forced = run(wtNew, ["merge-next", "--force"])
    expect(forced.status).toBe(0)
    expect(lease("new").status).toBe("done")
    expect(lease("old").status).toBe("submitted")

    // explicit --target lands the named other (separate setup: not stale)
    rmSync(dir, { recursive: true, force: true })
    setup("true")
    expect(run(dir, ["claim", "old", "--agent", "t", "--paths", "old.txt"]).status).toBe(0)
    const wtOld2 = join(dir, "worktree", "wt-old")
    writeFileSync(join(wtOld2, "old.txt"), "o\n")
    git(wtOld2, ["add", "-A"])
    git(wtOld2, ["commit", "-q", "-m", "old"], "2026-11-02T10:00:00+00:00")
    expect(run(wtOld2, ["submit"]).status).toBe(0)
    expect(run(dir, ["claim", "new", "--agent", "t", "--paths", "new.txt"]).status).toBe(0)
    const wtNew2 = join(dir, "worktree", "wt-new")
    writeFileSync(join(wtNew2, "new.txt"), "n\n")
    git(wtNew2, ["add", "-A"])
    git(wtNew2, ["commit", "-q", "-m", "new"], "2026-11-02T10:01:00+00:00")
    expect(run(wtNew2, ["submit"]).status).toBe(0)
    const r2 = run(wtNew2, ["merge-next", "--target", "old"])
    expect(r2.status).toBe(0)
    expect(lease("old").status).toBe("done")
    expect(lease("new").status).toBe("submitted")
  })

  test("a stale-base lease aborts with a rebase hint without a half-merge; dev untouched", () => {
    setup("true")
    expect(run(dir, ["claim", "a", "--agent", "t", "--paths", "a.txt"]).status).toBe(0)
    expect(run(dir, ["claim", "b", "--agent", "t", "--paths", "b.txt"]).status).toBe(0)
    const wtA = join(dir, "worktree", "wt-a")
    const wtB = join(dir, "worktree", "wt-b")

    writeFileSync(join(wtA, "a.txt"), "a\n")
    git(wtA, ["add", "-A"])
    git(wtA, ["commit", "-q", "-m", "a"], "2026-11-02T10:00:00+00:00")
    expect(run(wtA, ["submit"]).status).toBe(0)
    expect(run(wtA, ["merge-next"]).status).toBe(0) // dev advances

    writeFileSync(join(wtB, "b.txt"), "b\n")
    git(wtB, ["add", "-A"])
    git(wtB, ["commit", "-q", "-m", "b"], "2026-11-02T10:01:00+00:00")
    expect(run(wtB, ["submit"]).status).toBe(0)

    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const r = run(wtB, ["merge-next"])
    expect(r.status).toBe(1)
    expect(`${r.stderr}${r.stdout}`).toContain("rebase")
    expect(`${r.stderr}${r.stdout}`).toMatch(/stale|rebase/i)
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(git(dir, ["branch", "--list", "merge-check-*"]).trim()).toBe("")
    expect(lease("b").status).toBe("submitted")
  })

  test("after any merge, a previously deleted committed key does not reappear in state.json", () => {
    setup("true")
    // Commit state.json on dev with a dead key present.
    const sf = join(dir, ".goal-loop", "coordinator", "state.json")
    const st = JSON.parse(readFileSync(sf, "utf8"))
    st.leases["dead"] = {
      agent: "x",
      paths: "x/**",
      branch: "wt/dead",
      worktree: "worktree/wt-dead",
      status: "claimed",
      createdAt: "2026-01-01T00:00:00Z",
    }
    writeFileSync(sf, JSON.stringify(st, null, 2) + "\n")
    git(dir, ["add", ".goal-loop/coordinator/state.json"])
    git(dir, ["commit", "-q", "-m", "commit dead key"])

    // Remove dead key from live state (no branch exists, so it must not be resurrected).
    const live = JSON.parse(readFileSync(sf, "utf8"))
    delete live.leases["dead"]
    writeFileSync(sf, JSON.stringify(live, null, 2) + "\n")

    const wt = claimCommitSubmit("real", { f: "x\n" }, "2026-11-02T10:00:00+00:00")
    expect(run(wt, ["merge-next"]).status).toBe(0)
    const after = JSON.parse(readFileSync(sf, "utf8"))
    expect(after.leases["dead"]).toBeUndefined()
    expect(after.leases["real"]?.status).toBe("done")
  })

  test("merge-next --wait auto-rebases a stale target onto current dev and lands it", () => {
    setup("true")
    expect(run(dir, ["claim", "a", "--agent", "t", "--paths", "a.txt"]).status).toBe(0)
    expect(run(dir, ["claim", "b", "--agent", "t", "--paths", "b.txt"]).status).toBe(0)
    const wtA = join(dir, "worktree", "wt-a")
    const wtB = join(dir, "worktree", "wt-b")
    writeFileSync(join(wtA, "a.txt"), "a\n")
    git(wtA, ["add", "-A"])
    git(wtA, ["commit", "-q", "-m", "a"], "2026-11-02T10:00:00+00:00")
    expect(run(wtA, ["submit"]).status).toBe(0)
    expect(run(wtA, ["merge-next"]).status).toBe(0) // dev advances under b

    writeFileSync(join(wtB, "b.txt"), "b\n")
    git(wtB, ["add", "-A"])
    git(wtB, ["commit", "-q", "-m", "b"], "2026-11-02T10:01:00+00:00")
    expect(run(wtB, ["submit"]).status).toBe(0)
    expect(lease("b").status).toBe("submitted")

    const result = run(wtB, ["merge-next", "--wait"])
    const out = `${result.stderr}${result.stdout}`
    expect(result.status).toBe(0)
    expect(out).toContain("auto-rebas")
    expect(out).toContain("advanced to")
    expect(out).not.toContain("gate green on the rebased tree")
    expect(git(dir, ["show", "dev:a.txt"]).trim()).toBe("a")
    expect(git(dir, ["show", "dev:b.txt"]).trim()).toBe("b")
    expect(lease("b").status).toBe("done")
    // The worktree had no work of its own, so the rebase delta must not be preserved as
    // "uncommitted work": applying such a ref would revert this very merge.
    expect(out).not.toContain("preserved as a saved ref")
    expect(git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"])).toBe("")
  })

  test("merge-next --wait still preserves a worktree's real uncommitted work", () => {
    setup("true")
    expect(run(dir, ["claim", "a", "--agent", "t", "--paths", "a.txt"]).status).toBe(0)
    expect(run(dir, ["claim", "b", "--agent", "t", "--paths", "b.txt"]).status).toBe(0)
    const wtA = join(dir, "worktree", "wt-a")
    const wtB = join(dir, "worktree", "wt-b")
    writeFileSync(join(wtA, "a.txt"), "a\n")
    git(wtA, ["add", "-A"])
    git(wtA, ["commit", "-q", "-m", "a"], "2026-11-02T10:00:00+00:00")
    expect(run(wtA, ["submit"]).status).toBe(0)
    expect(run(wtA, ["merge-next"]).status).toBe(0) // dev advances under b

    writeFileSync(join(wtB, "b.txt"), "b\n")
    git(wtB, ["add", "-A"])
    git(wtB, ["commit", "-q", "-m", "b"], "2026-11-02T10:01:00+00:00")
    expect(run(wtB, ["submit"]).status).toBe(0)
    // Work left behind after submit: the merge must never land without preserving it.
    writeFileSync(join(wtB, "b.txt"), "b\nlocal edit\n")

    const result = run(wtB, ["merge-next", "--wait"])
    expect(result.status).toBe(0)
    expect(`${result.stderr}${result.stdout}`).toContain("preserved as a saved ref")
    const refs = git(dir, ["for-each-ref", "--format=%(refname)", "refs/coordinator/saved/"]).trim().split("\n").filter(Boolean)
    expect(refs.length).toBe(1)
    const ref = refs[0]!
    expect(git(dir, ["show", `${ref}:b.txt`])).toBe("b\nlocal edit\n")
    // ...and only that: the rebase delta (a.txt from dev) is not part of the saved work.
    expect(git(dir, ["diff", "--name-only", `${ref}^`, ref]).trim()).toBe("b.txt")
  })

  test("a stale --wait landing runs the gate exactly once (merged tree only, no rebased-tree re-check)", () => {
    setup("true")
    // Counting gate: every `bun run check` appends one line to a counter outside the
    // fixture repo (an untracked counter inside it would dirty the main checkout mid-merge).
    const counter = join(tmpdir(), `coordinator-gate-count-${process.pid}.txt`)
    rmSync(counter, { force: true })
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(
      join(dir, "script", "gate", "count-check.ts"),
      `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(counter)}, "x\\n");\n`,
    )
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "bun script/gate/count-check.ts" } }) + "\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "counting gate"])
    const gateRuns = () => existsSync(counter) ? readFileSync(counter, "utf8").split("\n").filter(Boolean).length : 0

    expect(run(dir, ["claim", "a", "--agent", "t", "--paths", "a.txt"]).status).toBe(0)
    expect(run(dir, ["claim", "b", "--agent", "t", "--paths", "b.txt"]).status).toBe(0)
    const wtA = join(dir, "worktree", "wt-a")
    const wtB = join(dir, "worktree", "wt-b")
    writeFileSync(join(wtA, "a.txt"), "a\n")
    git(wtA, ["add", "-A"])
    git(wtA, ["commit", "-q", "-m", "a"], "2026-11-02T10:00:00+00:00")
    expect(run(wtA, ["submit"]).status).toBe(0)
    expect(run(wtA, ["merge-next"]).status).toBe(0) // dev advances under b; gate ran once for a
    expect(gateRuns()).toBe(1)

    writeFileSync(join(wtB, "b.txt"), "b\n")
    git(wtB, ["add", "-A"])
    git(wtB, ["commit", "-q", "-m", "b"], "2026-11-02T10:01:00+00:00")
    expect(run(wtB, ["submit"]).status).toBe(0)
    // b is stale, so --wait auto-rebases it. The merged-tree gate is the only check:
    // a rebased-tree re-check would make this delta 2.
    expect(run(wtB, ["merge-next", "--wait"]).status).toBe(0)
    expect(gateRuns()).toBe(2)
    expect(lease("b").status).toBe("done")
    rmSync(counter, { force: true })
  })

  test("a rebase conflict under --wait aborts with dev untouched", () => {
    setup("true")
    // Both leases branch from the same pre-merge dev. a lands first, so b's rebase must replay
    // its add of shared.txt on top of a's different add — an add/add conflict.
    expect(run(dir, ["claim", "a", "--agent", "t", "--paths", "shared.txt"]).status).toBe(0)
    // The second claim overlaps a live lease; force it so the fixture can stage both.
    expect(run(dir, ["claim", "b", "--agent", "t", "--paths", "shared.txt", "--force"]).status).toBe(0)
    const wtA = join(dir, "worktree", "wt-a")
    const wtB = join(dir, "worktree", "wt-b")
    writeFileSync(join(wtA, "shared.txt"), "from a\n")
    git(wtA, ["add", "-A"])
    git(wtA, ["commit", "-q", "-m", "a"], "2026-11-02T10:00:00+00:00")
    expect(run(wtA, ["submit"]).status).toBe(0)
    expect(run(wtA, ["merge-next"]).status).toBe(0)
    writeFileSync(join(wtB, "shared.txt"), "from b\n")
    git(wtB, ["add", "-A"])
    git(wtB, ["commit", "-q", "-m", "b"], "2026-11-02T10:01:00+00:00")
    expect(run(wtB, ["submit"]).status).toBe(0)
    const devBefore = git(dir, ["rev-parse", "dev"]).trim()
    const result = run(wtB, ["merge-next", "--wait"])
    expect(result.status).toBe(1)
    expect(`${result.stderr}${result.stdout}`).toMatch(/conflict/i)
    expect(git(dir, ["rev-parse", "dev"]).trim()).toBe(devBefore)
    expect(lease("b").status).toBe("submitted")
  })

  test("--wait-for-turn times out while not head, then waits through to a green landing", async () => {
    setup("true")
    expect(run(dir, ["claim", "old", "--agent", "t", "--paths", "old.txt"]).status).toBe(0)
    const wtOld = join(dir, "worktree", "wt-old")
    writeFileSync(join(wtOld, "old.txt"), "o\n")
    git(wtOld, ["add", "-A"])
    git(wtOld, ["commit", "-q", "-m", "old"], "2026-11-02T10:00:00+00:00")
    expect(run(wtOld, ["submit"]).status).toBe(0)
    expect(run(dir, ["claim", "new", "--agent", "t", "--paths", "new.txt"]).status).toBe(0)
    const wtNew = join(dir, "worktree", "wt-new")
    writeFileSync(join(wtNew, "new.txt"), "n\n")
    git(wtNew, ["add", "-A"])
    git(wtNew, ["commit", "-q", "-m", "new"], "2026-11-02T10:01:00+00:00")
    expect(run(wtNew, ["submit"]).status).toBe(0)

    const timed = run(wtNew, ["merge-next", "--wait-for-turn"], { COORDINATOR_WAIT_FOR_TURN_TIMEOUT: "1" })
    expect(timed.status).toBe(1)
    expect(`${timed.stderr}${timed.stdout}`).toContain("timed out")
    expect(`${timed.stderr}${timed.stdout}`).toContain("FIFO head")
    expect(lease("new").status).toBe("submitted")

    // `merge-next --wait` implies FIFO waiting (no separate `--wait-for-turn`): invoke it on the
    // still-queued lease, then land the ahead head; the queued call waits its turn and lands green.
    const queued = Bun.spawn([SCRIPT, "merge-next", "--wait"], { cwd: wtNew, env: { ...GIT_ENV }, stdout: "pipe", stderr: "pipe" })
    expect(run(wtOld, ["merge-next"]).status).toBe(0)
    const queuedOutput = (await new Response(queued.stdout).text()) + (await new Response(queued.stderr).text())
    expect(await queued.exited).toBe(0)
    expect(queuedOutput).not.toContain("timed out")
    expect(queuedOutput).not.toContain("not the FIFO head")
    expect(lease("new").status).toBe("done")
  })

  test("--wait-for-turn with an empty COORDINATOR_WAIT_FOR_TURN_TIMEOUT warns and uses 300", () => {
    setup("true")
    expect(run(dir, ["claim", "old", "--agent", "t", "--paths", "old.txt"]).status).toBe(0)
    const wtOld = join(dir, "worktree", "wt-old")
    writeFileSync(join(wtOld, "old.txt"), "o\n")
    git(wtOld, ["add", "-A"])
    git(wtOld, ["commit", "-q", "-m", "old"], "2026-11-02T10:00:00+00:00")
    expect(run(wtOld, ["submit"]).status).toBe(0)
    expect(run(dir, ["claim", "new", "--agent", "t", "--paths", "new.txt"]).status).toBe(0)
    const wtNew = join(dir, "worktree", "wt-new")
    writeFileSync(join(wtNew, "new.txt"), "n\n")
    git(wtNew, ["add", "-A"])
    git(wtNew, ["commit", "-q", "-m", "new"], "2026-11-02T10:01:00+00:00")
    expect(run(wtNew, ["submit"]).status).toBe(0)

    // The 300s fallback would hang the test, so kill the wait once the warning lands.
    const timed = spawnSync(SCRIPT, ["merge-next", "--wait-for-turn"], {
      cwd: wtNew, encoding: "utf8", timeout: 4000,
      env: { ...GIT_ENV, COORDINATOR_WAIT_FOR_TURN_TIMEOUT: "" },
    })
    const out = `${timed.stderr}${timed.stdout}`
    expect(out).toContain("COORDINATOR_WAIT_FOR_TURN_TIMEOUT= is not a number; using 300")
    expect(out).toContain("waiting up to 300s")
    expect(lease("new").status).toBe("submitted")
  })

  test("--wait queues behind a peer merge instead of reporting its lease missing from the reset live state", async () => {
    setup("true")
    claimCommitSubmit("old", { "old.txt": "o\n" }, "2026-11-02T10:00:00+00:00", "old.txt")
    claimCommitSubmit("target", { "target.txt": "t\n" }, "2026-11-02T10:01:00+00:00", "target.txt")

    // Model a peer merge mid-flight: the live state file is the reset committed copy
    // (no target lease), the pre-merge snapshot stash has both leases submitted, and
    // the merge lock is held by a short-lived peer that restores live state on release.
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const snapshot = JSON.parse(readFileSync(statePath, "utf8"))
    snapshot.leases.old.submittedAt = "2026-11-02T10:00:00Z"
    snapshot.leases.target.submittedAt = "2026-11-02T10:01:00Z"
    const stashPath = join(dir, ".goal-loop/coordinator/.state-stash.testpeer")
    writeFileSync(stashPath, JSON.stringify(snapshot) + "\n")
    const live = JSON.parse(JSON.stringify(snapshot))
    delete live.leases.target
    writeFileSync(statePath, JSON.stringify(live) + "\n")

    const lockDir = join(dir, ".goal-loop/coordinator/.merge-lock")
    mkdirSync(lockDir, { recursive: true })
    const peer = Bun.spawn(
      ["bash", "-c", `sleep 0.3; cp ${JSON.stringify(stashPath)} ${JSON.stringify(statePath)}; rm -rf ${JSON.stringify(lockDir)}`],
      { stdout: "ignore", stderr: "ignore" },
    )
    writeFileSync(join(lockDir, "holder"), `slug=old branch=wt/old pid=${peer.pid} started=2026-11-02T10:00:00Z\n`)
    writeFileSync(join(lockDir, "state-stash"), stashPath + "\n")

    const result = run(dir, ["merge-next", "--wait", "--target", "target"], { COORDINATOR_WAIT_FOR_TURN_TIMEOUT: "2" })
    await peer.exited
    const out = `${result.stderr}${result.stdout}`
    expect(out).not.toContain("no lease for target")
    expect(out).toContain("timed out")
    expect(out).toContain("FIFO head")
    expect(result.status).toBe(1)
    expect(lease("target").status).toBe("submitted")
  })

  test("merge-next --wait waits out a merge lock taken during the FIFO wait instead of failing to a manual re-run", async () => {
    setup("true")
    claimCommitSubmit("old", { "old.txt": "o\n" }, "2026-11-02T10:00:00+00:00", "old.txt")
    claimCommitSubmit("target", { "target.txt": "t\n" }, "2026-11-02T10:01:00+00:00", "target.txt")

    const queued = Bun.spawn([SCRIPT, "merge-next", "--wait", "--target", "target"], {
      cwd: dir,
      env: { ...GIT_ENV, COORDINATOR_WAIT_FOR_TURN_TIMEOUT: "30" },
      stdout: "pipe",
      stderr: "pipe",
    })
    // Wait until the initial lock drain is done and the FIFO wait has begun: that is the
    // window in which a peer merge can take the lock after the drain.
    const decoder = new TextDecoder()
    let stderrText = ""
    const reader = queued.stderr.getReader()
    while (!stderrText.includes("waiting up to")) {
      const chunk = await reader.read()
      if (chunk.done) break
      stderrText += decoder.decode(chunk.value)
    }
    expect(stderrText).toContain("waiting up to")

    // Peer merge: hold the real merge flock with a live holder for a few seconds.
    const lockFile = join(dir, ".goal-loop", "coordinator", ".merge-lock-file")
    const lockDir = join(dir, ".goal-loop", "coordinator", ".merge-lock")
    const holderFile = join(lockDir, "holder")
    const holder = Bun.spawn(["bash", "-c",
      `exec 9<>${JSON.stringify(lockFile)}; flock 9; mkdir -p ${JSON.stringify(lockDir)}; ` +
        `printf 'slug=peer branch=wt/peer pid=%s started=%s\\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > ${JSON.stringify(holderFile)}; ` +
        `sleep 4; rm -f ${JSON.stringify(holderFile)}; rmdir ${JSON.stringify(lockDir)}`,
    ], { stdout: "ignore", stderr: "ignore" })
    const holderDeadline = Date.now() + 4000
    while (!existsSync(holderFile) && Date.now() < holderDeadline) await new Promise((resolve) => setTimeout(resolve, 25))
    expect(existsSync(holderFile)).toBe(true)

    // The head lease finishes elsewhere: target becomes the FIFO head while the peer
    // still holds the lock, so the landing must wait for it instead of refusing.
    const statePath = join(dir, ".goal-loop", "coordinator", "state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases.old.status = "done"
    writeFileSync(`${statePath}.test-tmp`, JSON.stringify(state) + "\n")
    renameSync(`${statePath}.test-tmp`, statePath)

    let rest = ""
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      rest += decoder.decode(chunk.value)
    }
    const stdoutText = await new Response(queued.stdout).text()
    await holder.exited
    const status = await queued.exited
    const out = `${stdoutText}${stderrText}${rest}`
    expect(out).not.toContain("error: merge lock held")
    expect(status, out).toBe(0)
    expect(lease("target").status).toBe("done")
  }, 20000)

  test("release refuses when the ahead count cannot be read instead of reading it as a clean 0", () => {
    setup("true")
    expect(run(dir, ["claim", "alpha", "--agent", "t", "--paths", "alpha.txt"]).status).toBe(0)
    const shimEnv = failingGitShim("rev-list --count")
    const blockedRelease = run(dir, ["release", "alpha"], shimEnv)
    expect(blockedRelease.status, blockedRelease.stderr).toBe(1)
    expect(blockedRelease.stderr).toContain("ahead count unknown")
    expect(lease("alpha").status).toBe("claimed")

    const forced = run(dir, ["release", "alpha", "--force"], shimEnv)
    expect(forced.status, forced.stderr).toBe(0)
    expect(lease("alpha").status).toBe("done")
  })

  test("a crafted lease worktree path cannot reach outside the repository", () => {
    setup("true")
    expect(run(dir, ["claim", "alpha", "--agent", "t", "--paths", "alpha.txt"]).status).toBe(0)
    const victim = mkdtempSync(join(tmpdir(), "coordinator-victim-"))
    extraDirs.push(victim)
    git(victim, ["init", "-q", "-b", "main"])
    writeFileSync(join(victim, "keep.txt"), "base\n")
    git(victim, ["add", "-A"])
    git(victim, ["commit", "-q", "-m", "base"])
    writeFileSync(join(victim, "keep.txt"), "edited\n")

    // state.json is a shared, submit-exempt file: an agent can commit this field through the
    // normal claim/submit flow. A `../` value once made release stash an unrelated repo's work.
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases.alpha.worktree = `../${basename(victim)}`
    writeFileSync(statePath, JSON.stringify(state))

    const result = run(dir, ["release", "alpha", "--force"])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain("outside")
    expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("edited\n")
    expect(git(victim, ["stash", "list"]).trim()).toBe("")
    rmSync(victim, { recursive: true, force: true })
  })

  test("merge-abort rejects glob characters instead of deleting other leases' scratch branches", () => {
    setup("true")
    git(dir, ["branch", "merge-check-alpha-1"])
    git(dir, ["branch", "merge-check-beta-1"])

    const abort = run(dir, ["merge-abort", "*"])
    expect(abort.status).toBe(1)
    expect(abort.stderr).toContain("invalid lease name")
    const branches = git(dir, ["branch", "--format=%(refname:short)"])
    expect(branches).toContain("merge-check-alpha-1")
    expect(branches).toContain("merge-check-beta-1")

    const done = run(dir, ["merge-done", "*"])
    expect(done.status).toBe(1)
    expect(done.stderr).toContain("invalid lease name")
    expect(git(dir, ["branch", "--format=%(refname:short)"])).toContain("merge-check-alpha-1")
  })

  test("a committed symlink in changelog-pending is not followed into the published changelog", () => {
    setup("true")
    const page = "<!doctype html><html><body>\n<!-- changes:start -->\n<!-- changes:end -->\n</body></html>\n"
    mkdirSync(join(dir, "docs"), { recursive: true })
    writeFileSync(join(dir, "docs/changelog.html"), page)
    mkdirSync(join(dir, "script", "gate"), { recursive: true })
    writeFileSync(join(dir, "script", "gate", "docs-watch.ts"), "process.exit(0)\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "changelog page"])

    const secretDir = mkdtempSync(join(tmpdir(), "coordinator-secret-"))
    extraDirs.push(secretDir)
    const secret = "TOP-SECRET-DO-NOT-PUBLISH"
    writeFileSync(join(secretDir, "secret.md"), `${secret}\n`)
    const wt = join(dir, "worktree", "wt-symlink-note")
    expect(run(dir, ["claim", "symlink-note", "--agent", "t", "--paths", "src/**,.goal-loop/changelog-pending/**"]).status).toBe(0)
    mkdirSync(join(wt, "src"), { recursive: true })
    writeFileSync(join(wt, "src/note.ts"), "export {}\n")
    mkdirSync(join(wt, ".goal-loop", "changelog-pending"), { recursive: true })
    symlinkSync(join(secretDir, "secret.md"), join(wt, ".goal-loop/changelog-pending/symlink-note.md"))
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "symlink note"])
    expect(run(wt, ["submit"]).status).toBe(0)

    const result = run(wt, ["merge-next"])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain("skipping symlinked changelog note")
    expect(git(dir, ["show", "dev:docs/changelog.html"])).not.toContain(secret)
    rmSync(secretDir, { recursive: true, force: true })
  })

})

describe("unreadable coordinator state fails closed (coordinator-state-read-unknowns)", () => {
  test("claim --force refuses over a lease record it cannot read instead of overwriting it", () => {
    setup("true")
    expect(run(dir, ["claim", "alpha", "--agent", "t", "--paths", "."]).status).toBe(0)
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases.alpha = "junk"
    writeFileSync(statePath, JSON.stringify(state) + "\n")
    const forcedClaim = run(dir, ["claim", "alpha", "--agent", "t", "--paths", ".", "--force"])
    expect(forcedClaim.status).toBe(1)
    expect(forcedClaim.stderr).toContain("could not read")
    expect(lease("alpha")).toBe("junk")
  })

  test("the overlap check refuses when another lease's claimed paths cannot be read", () => {
    setup("true")
    expect(run(dir, ["claim", "first", "--agent", "t", "--paths", "src/shared"]).status).toBe(0)
    const statePath = join(dir, ".goal-loop/coordinator/state.json")
    const state = JSON.parse(readFileSync(statePath, "utf8"))
    state.leases.first = "junk"
    writeFileSync(statePath, JSON.stringify(state) + "\n")
    const overlappingClaim = run(dir, ["claim", "second", "--agent", "t", "--paths", "src/shared"])
    expect(overlappingClaim.status).toBe(1)
    expect(overlappingClaim.stderr).toContain("could not read the claimed paths")
    expect(git(dir, ["branch", "--list", "wt/second"]).trim()).toBe("")
  })
})

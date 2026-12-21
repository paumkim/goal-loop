/**
 * The room protocol: `identify` registers a live agent's messaging address on its own
 * lease, and `peers` reports who else is present without writing state or taking a lock.
 * These tests run the real bash binary in a throwaway repo with real worktrees.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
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

const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" })
const run = (dir: string, args: string[]) => spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: GIT_ENV })

let dir = ""
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ""
})

function setup(): void {
  dir = mkdtempSync(join(tmpdir(), "coordinator-peers-"))
  git(dir, ["init", "-q", "-b", "dev"])
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { check: "true" } }) + "\n")
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop", "coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  writeFileSync(join(dir, ".goal-loop", "coordinator/state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", "initial"])
}

const wtOf = (slug: string) => join(dir, "worktree", `wt-${slug}`)
const claim = (slug: string) => {
  // Distinct scopes: `--paths .` would overlap every other live lease in the fixture.
  const scope = `${slug}.txt`
  const c = run(dir, ["claim", slug, "--agent", slug, "--paths", scope])
  expect(c.status, c.stderr + c.stdout).toBe(0)
  return wtOf(slug)
}
const state = () => JSON.parse(readFileSync(join(dir, ".goal-loop", "coordinator/state.json"), "utf8"))
const peers = (cwd: string) => {
  const result = run(cwd, ["peers", "--json"])
  expect(result.status).toBe(0)
  return JSON.parse(result.stdout)
}

describe("coordinator room protocol", () => {
  test("peers shows the other live agent, not the caller, and drops done leases", () => {
    setup()
    const alpha = claim("alpha")
    const beta = claim("beta")
    expect(run(beta, ["identify", "ses_beta"]).status).toBe(0)

    const fromAlpha = peers(alpha)
    expect(fromAlpha.self.slug).toBe("alpha")
    expect(fromAlpha.self.session).toBe(null)
    // Self carries the same fields as a peer entry, so a JSON consumer need not special-case it.
    expect(fromAlpha.self).toMatchObject({
      paths: "alpha.txt",
      worktree: "worktree/wt-alpha",
      mergeInProgress: false,
    })
    expect(fromAlpha.peers.map((p: { slug: string }) => p.slug)).toEqual(["beta"])
    expect(fromAlpha.peers[0]).toMatchObject({
      agent: "beta",
      session: "ses_beta",
      status: "claimed",
      paths: "beta.txt",
      mergeInProgress: false,
    })
    expect(fromAlpha.summary).toMatchObject({ live: 2, claimed: 2, submitted: 0, registered: 1 })

    expect(run(dir, ["release", "beta"]).status).toBe(0)
    const afterRelease = peers(alpha)
    expect(afterRelease.peers).toEqual([])
    expect(afterRelease.summary.live).toBe(1)
  })

  test("from the main checkout self is null and every live agent is a peer", () => {
    setup()
    claim("alpha")
    const beta = claim("beta")
    expect(run(beta, ["identify", "ses_beta"]).status).toBe(0)

    const fromMain = peers(dir)
    expect(fromMain.self).toBe(null)
    expect(fromMain.peers.map((p: { slug: string }) => p.slug).sort()).toEqual(["alpha", "beta"])
    expect(fromMain.peers.find((p: { slug: string }) => p.slug === "beta").session).toBe("ses_beta")
  })

  test("identify is atomic, records a timestamp, and refuses a second live lease with the same address", () => {
    setup()
    const alpha = claim("alpha")
    const beta = claim("beta")

    const ok = run(alpha, ["identify", "ses_shared"])
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain("identified alpha as ses_shared")
    expect(state().leases.alpha.session).toBe("ses_shared")
    expect(typeof state().leases.alpha.sessionAt).toBe("string")

    const clash = run(beta, ["identify", "ses_shared"])
    expect(clash.status).toBe(1)
    expect(clash.stderr).toContain("already registered by alpha")
    expect(state().leases.beta.session).toBeUndefined()

    // Re-identifying the same lease with the same address is idempotent.
    expect(run(alpha, ["identify", "ses_shared"]).status).toBe(0)
  })

  test("submitted agents carry their FIFO turn; turn position follows submission order", () => {
    setup()
    const first = claim("first")
    writeFileSync(join(first, "first.txt"), "1\n")
    git(first, ["add", "-A"])
    git(first, ["commit", "-q", "-m", "first"])
    expect(run(first, ["submit"]).status).toBe(0)

    const second = claim("second")
    writeFileSync(join(second, "second.txt"), "2\n")
    git(second, ["add", "-A"])
    git(second, ["commit", "-q", "-m", "second"])
    expect(run(second, ["submit"]).status).toBe(0)

    const roster = peers(second)
    expect(roster.self.turn).toBe(2)
    expect(roster.peers[0]).toMatchObject({ slug: "first", status: "submitted", turn: 1 })
    expect(roster.summary).toMatchObject({ submitted: 2 })
  })

  test("queue follows submission order when submit timestamps tie", () => {
    setup()
    const first = claim("first")
    const second = claim("second")

    for (const [wt, slug] of [[second, "second"], [first, "first"]] as const) {
      writeFileSync(join(wt, `${slug}.txt`), `${slug}\n`)
      git(wt, ["add", "-A"])
      git(wt, ["commit", "-q", "-m", slug])
      expect(run(wt, ["submit"]).status).toBe(0)
    }

    // The stable FIFO sort needs submission order as its tie-breaker when stamps are equal.
    const tied = state()
    tied.leases.first.submittedAt = "2026-12-20T00:00:00Z"
    tied.leases.second.submittedAt = "2026-12-20T00:00:00Z"
    writeFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), JSON.stringify(tied) + "\n")

    const queueResult = run(dir, ["queue", "--json"])
    expect(queueResult.status).toBe(0)
    expect(JSON.parse(queueResult.stdout).queue.map((entry: { slug: string }) => entry.slug)).toEqual(["second", "first"])
  })

  test("peers never writes state, even from a worktree mid-merge", () => {
    setup()
    const alpha = claim("alpha")
    const beta = claim("beta")
    expect(run(beta, ["identify", "ses_beta"]).status).toBe(0)
    const before = readFileSync(join(dir, ".goal-loop", "coordinator/state.json"), "utf8")

    expect(run(alpha, ["peers", "--json"]).status).toBe(0)
    expect(run(alpha, ["peers"]).status).toBe(0)
    expect(run(dir, ["peers", "--json"]).status).toBe(0)

    expect(readFileSync(join(dir, ".goal-loop", "coordinator/state.json"), "utf8")).toBe(before)
  })

  test("peers on a fresh repo (no state file yet) writes no state and takes no lock", () => {
    setup()
    // setup() pre-creates state.json; a fresh repo has none — that first-init
    // path is where ensure_state used to create state.json + .state.lock,
    // contradicting the read-only promise in the help text and README.
    rmSync(join(dir, ".goal-loop", "coordinator", "state.json"))
    const statePath = join(dir, ".goal-loop", "coordinator", "state.json")
    const lockPath = join(dir, ".goal-loop", "coordinator", ".state.lock")

    const fresh = peers(dir)
    expect(fresh.self).toBe(null)
    expect(fresh.peers).toEqual([])
    expect(fresh.summary.live).toBe(0)
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    const plain = run(dir, ["peers"])
    expect(plain.status, plain.stderr + plain.stdout).toBe(0)
    expect(plain.stdout).toContain("0 live agent(s)")
    expect(existsSync(statePath)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)
  })

  test("identify rejects malformed ids, unknown leases and done leases", () => {
    setup()
    const alpha = claim("alpha")

    const bad = run(alpha, ["identify", "not a session"])
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain("session id may contain only")
    expect(state().leases.alpha.session).toBeUndefined()

    const unknown = run(alpha, ["identify", "ses_x", "--slug", "missing"])
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toContain("no lease for missing")

    expect(run(dir, ["release", "alpha"]).status).toBe(0)
    // release removed the alpha worktree, so run from the main checkout with --slug.
    const done = run(dir, ["identify", "ses_x", "--slug", "alpha"])
    expect(done.status).toBe(1)
    expect(done.stderr).toContain("is done")
  })

  test("heartbeat publishes what an agent is working on and peers shows it", () => {
    setup()
    const alpha = claim("alpha")
    claim("beta")

    const stamped = run(alpha, ["heartbeat", "--note", "rewriting the room protocol"])
    expect(stamped.status, stamped.stderr + stamped.stdout).toBe(0)
    expect(stamped.stdout).toContain("heartbeat ok for alpha")
    expect(state().leases.alpha.activity).toBe("rewriting the room protocol")
    expect(typeof state().leases.alpha.activityAt).toBe("string")

    // A bare heartbeat refreshes the time but keeps the last note.
    expect(run(alpha, ["heartbeat"]).status).toBe(0)
    expect(state().leases.alpha.activity).toBe("rewriting the room protocol")

    // From the main checkout the lease is named explicitly.
    expect(run(dir, ["heartbeat", "--note", "waiting on review", "--slug", "beta"]).status).toBe(0)
    const roster = peers(dir)
    expect(roster.peers.find((p: { slug: string }) => p.slug === "alpha").activity).toBe("rewriting the room protocol")
    expect(roster.peers.find((p: { slug: string }) => p.slug === "beta").activity).toBe("waiting on review")
    expect(roster.peers.every((p: { activityAt: string }) => typeof p.activityAt === "string")).toBe(true)
  })

  test("heartbeat refuses unknown leases, done leases and malformed notes", () => {
    setup()
    const alpha = claim("alpha")

    const unknown = run(alpha, ["heartbeat", "--slug", "missing"])
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toContain("no lease for missing")

    const multiline = run(alpha, ["heartbeat", "--note", "line one\nline two"])
    expect(multiline.status).toBe(1)
    expect(multiline.stderr).toContain("may not contain newlines or tabs")
    // A rejected note must not overwrite the automatic claim heartbeat.
    expect(state().leases.alpha.activity).toBe("claimed alpha — ready for work")

    expect(run(dir, ["release", "alpha"]).status).toBe(0)
    const done = run(dir, ["heartbeat", "--note", "x", "--slug", "alpha"])
    expect(done.status).toBe(1)
    expect(done.stderr).toContain("is done")
  })

  test("peers splits active (claimed) from idle (submitted) and prints it in plain output", () => {
    setup()
    const working = claim("working")
    const waiting = claim("waiting")
    writeFileSync(join(waiting, "waiting.txt"), "1\n")
    git(waiting, ["add", "-A"])
    git(waiting, ["commit", "-q", "-m", "waiting"])
    expect(run(waiting, ["submit"]).status).toBe(0)

    const roster = peers(working)
    expect(roster.summary).toMatchObject({ live: 2, active: 1, idle: 1, submitted: 1 })
    expect(roster.self.state).toBe("active")
    expect(roster.peers[0]).toMatchObject({ slug: "waiting", state: "idle", status: "submitted", turn: 1 })

    const plain = run(working, ["peers"])
    expect(plain.status).toBe(0)
    expect(plain.stdout).toContain("2 live agent(s), 1 active, 1 idle")
    expect(plain.stdout).toContain("waiting\twaiting\t-\tidle\tturn 1")
  })

  test("plain roster strips terminal control bytes from self-declared agent and activity text", () => {
    setup()
    const agent = `build\x1b]52;c;SU1BVElPTg==\x07`
    const note = `working\x1b[2J\x1b[1;31mFAKE\x1b[0m`
    expect(run(dir, ["claim", "alpha", "--agent", agent, "--paths", "alpha.txt"]).status).toBe(0)
    expect(run(wtOf("alpha"), ["heartbeat", "--note", note]).status).toBe(0)

    const plain = run(dir, ["peers"])
    expect(plain.status).toBe(0)
    // OSC 52 could rewrite the reader's clipboard and CSI could forge a whole status line.
    expect(plain.stdout).not.toContain("\x1b")
    expect(plain.stdout).not.toContain("\x07")
    expect(plain.stdout).toContain("build]52;c;SU1BVElPTg==")
    expect(plain.stdout).toContain("working[2J[1;31mFAKE[0m")

    // The machine-readable path keeps the original bytes (JSON-escaped), so data is not lost.
    const json = peers(dir)
    expect(json.peers[0].agent).toBe(agent)
    expect(json.peers[0].activity).toBe(note)
  })

  test("queue --json encodes agent names instead of interpolating them into fields", () => {
    setup()
    const agent = `x","role":"admin`
    expect(run(dir, ["claim", "alpha", "--agent", agent, "--paths", "alpha.txt"]).status).toBe(0)
    const wt = wtOf("alpha")
    writeFileSync(join(wt, "alpha.txt"), "1\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "alpha"])
    expect(run(wt, ["submit"]).status).toBe(0)

    const result = run(dir, ["queue", "--json"])
    expect(result.status).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(Object.keys(parsed.queue[0]).sort()).toEqual([
      "agent", "branch", "etaSeconds", "position", "slug", "submittedAt", "waitedSeconds",
    ])
    expect(parsed.queue[0].agent).toBe(agent)
    expect(parsed.queue[0]).not.toHaveProperty("role")

    const plain = run(dir, ["queue"])
    expect(plain.status).toBe(0)
    expect(plain.stdout).toContain(`agent ${agent}`)
  })

  test("queue --json round-trips backslashes and tabs in agent names", () => {
    setup()
    // jq @tsv escapes a backslash or a real TAB inside a value and a `read` pass cannot unescape
    // it; framing rows as JSON instead keeps every byte. A quote must stay data, not new fields.
    const agent = `we"ird\\name\tX`
    expect(run(dir, ["claim", "alpha", "--agent", agent, "--paths", "alpha.txt"]).status).toBe(0)
    const wt = wtOf("alpha")
    writeFileSync(join(wt, "alpha.txt"), "1\n")
    git(wt, ["add", "-A"])
    git(wt, ["commit", "-q", "-m", "alpha"])
    expect(run(wt, ["submit"]).status).toBe(0)

    const result = run(dir, ["queue", "--json"])
    expect(result.status).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.queue[0].agent).toBe(agent)
  })
})
